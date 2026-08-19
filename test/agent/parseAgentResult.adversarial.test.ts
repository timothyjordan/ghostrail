import { describe, it, expect } from "vitest";
import { parseAgentResult } from "../../src/agent/result.js";

/**
 * Adversarial tests for `parseAgentResult`, written from the spec
 * (`specs/silent-run-reason.spec.md`, TJ-1528) and the body-stripped facade
 * only. The implementation was never read.
 *
 * The oracle, restated from the spec:
 *
 *  - `{"status":"noop"}` stays a valid noop with no reason.
 *  - A non-empty string `reason` is trimmed and carried on the outcome.
 *  - A `reason` that is absent, not a string, empty, or only whitespace is
 *    OMITTED ENTIRELY rather than carried as an empty string, "so a consumer
 *    can test presence and get a truthful answer". That last clause is why
 *    these tests check `"reason" in outcome`, not just falsiness.
 *  - No other status gains a `reason`, and adding one to a
 *    `done`/`blocked`/`failed` document changes nothing about how it parses.
 *  - Pre-existing contract (facade): `done` requires a string `summary`
 *    (missing/empty becomes ""); `blocked` requires a string `questions`;
 *    `failed` requires a string `error`; anything unparseable, missing a valid
 *    `status`, or missing the field its status requires is reported as a
 *    `failed` outcome describing the problem, so a malformed result never
 *    crashes the loop.
 *
 * The 500-character bound in the spec is stated for `describeSilentRun`, not
 * for this layer, so no truncation is asserted here.
 */

type Outcome = ReturnType<typeof parseAgentResult>;
type Noop = Extract<Outcome, { status: "noop" }>;
type Done = Extract<Outcome, { status: "done" }>;
type Blocked = Extract<Outcome, { status: "blocked" }>;
type Failed = Extract<Outcome, { status: "failed" }>;

function asNoop(outcome: Outcome): Noop {
  expect(outcome.status).toBe("noop");
  return outcome as Noop;
}

function asDone(outcome: Outcome): Done {
  expect(outcome.status).toBe("done");
  return outcome as Done;
}

function asBlocked(outcome: Outcome): Blocked {
  expect(outcome.status).toBe("blocked");
  return outcome as Blocked;
}

function asFailed(outcome: Outcome): Failed {
  expect(outcome.status).toBe("failed");
  return outcome as Failed;
}

/** The spec's "omitted entirely" test: the key must genuinely not be there. */
function expectNoReasonKey(outcome: Outcome): void {
  expect("reason" in outcome).toBe(false);
  expect(Object.prototype.hasOwnProperty.call(outcome, "reason")).toBe(false);
  expect(Object.keys(outcome)).not.toContain("reason");
}

describe("parseAgentResult: noop without a reason", () => {
  it('treats {"status":"noop"} as a valid noop', () => {
    const outcome = asNoop(parseAgentResult('{"status":"noop"}'));
    expect(outcome.status).toBe("noop");
  });

  it("omits the reason key entirely when the document carries no reason", () => {
    // The spec is explicit that an absent reason is omitted rather than
    // carried as an empty string, so `"reason" in outcome` must be false.
    const outcome = parseAgentResult('{"status":"noop"}');
    expectNoReasonKey(outcome);
  });

  it("does not spread a reason across JSON.stringify of the outcome", () => {
    // A carried-but-undefined `reason` would still be invisible to
    // JSON.stringify, so this is a weaker check than the key test above; it
    // is here to pin the serialized shape a run row / tracker comment sees.
    const outcome = parseAgentResult('{"status":"noop"}');
    expect(JSON.parse(JSON.stringify(outcome))).toEqual({ status: "noop" });
  });

  it("still parses a bare noop when the document has surrounding whitespace", () => {
    const outcome = asNoop(parseAgentResult('  \n\t{"status":"noop"}\n  '));
    expect(outcome.status).toBe("noop");
    expectNoReasonKey(outcome);
  });
});

describe("parseAgentResult: noop with a usable reason", () => {
  it("carries a plain non-empty reason", () => {
    const outcome = asNoop(
      parseAgentResult('{"status":"noop","reason":"nothing to do here"}'),
    );
    expect(outcome.reason).toBe("nothing to do here");
    expect("reason" in outcome).toBe(true);
  });

  it("trims whitespace from both sides of the reason", () => {
    const outcome = asNoop(
      parseAgentResult('{"status":"noop","reason":"   already fixed upstream   "}'),
    );
    expect(outcome.reason).toBe("already fixed upstream");
  });

  it("trims newlines and tabs from both sides of the reason", () => {
    const outcome = asNoop(
      parseAgentResult('{"status":"noop","reason":"\\n\\t the tests already pass \\t\\n"}'),
    );
    expect(outcome.reason).toBe("the tests already pass");
  });

  it("preserves whitespace inside the reason while trimming the edges", () => {
    const outcome = asNoop(
      parseAgentResult(
        '{"status":"noop","reason":"  line one\\n\\nline two  "}',
      ),
    );
    expect(outcome.reason).toBe("line one\n\nline two");
  });

  it("preserves a reason whose only content is punctuation", () => {
    const outcome = asNoop(parseAgentResult('{"status":"noop","reason":"?"}'));
    expect(outcome.reason).toBe("?");
  });

  it("preserves unicode and emoji in the reason", () => {
    const outcome = asNoop(
      parseAgentResult('{"status":"noop","reason":" né ✅ done "}'),
    );
    expect(outcome.reason).toBe("né ✅ done");
  });

  it("does not truncate a very long reason at this layer", () => {
    // The 500-character bound with a trailing ellipsis is specified for
    // describeSilentRun, not for parseAgentResult, so a document-supplied
    // reason is carried whole.
    const long = "x".repeat(5000);
    const outcome = asNoop(
      parseAgentResult(JSON.stringify({ status: "noop", reason: long })),
    );
    expect(outcome.reason).toBe(long);
    expect(outcome.reason).toHaveLength(5000);
    expect(outcome.reason?.endsWith("…")).toBe(false);
  });

  it("trims a long reason but still keeps every character of its body", () => {
    const body = "y".repeat(1200);
    const outcome = asNoop(
      parseAgentResult(
        JSON.stringify({ status: "noop", reason: `   ${body}   ` }),
      ),
    );
    expect(outcome.reason).toBe(body);
  });
});

describe("parseAgentResult: noop reasons that must be omitted entirely", () => {
  const omittedReasons: Array<[label: string, document: string]> = [
    ["an empty string", '{"status":"noop","reason":""}'],
    ["a single space", '{"status":"noop","reason":" "}'],
    ["many spaces", '{"status":"noop","reason":"      "}'],
    ["tabs and newlines only", '{"status":"noop","reason":"\\t\\n\\r  "}'],
    ["an explicit null", '{"status":"noop","reason":null}'],
    ["the number 42", '{"status":"noop","reason":42}'],
    ["the number 0", '{"status":"noop","reason":0}'],
    ["a boolean true", '{"status":"noop","reason":true}'],
    ["a boolean false", '{"status":"noop","reason":false}'],
    ["an empty object", '{"status":"noop","reason":{}}'],
    ["a populated object", '{"status":"noop","reason":{"text":"nope"}}'],
    ["an empty array", '{"status":"noop","reason":[]}'],
    ["an array of strings", '{"status":"noop","reason":["nope"]}'],
    ["a nested array", '{"status":"noop","reason":[["nope"]]}'],
  ];

  for (const [label, document] of omittedReasons) {
    it(`stays a noop and omits the key when reason is ${label}`, () => {
      const outcome = asNoop(parseAgentResult(document));
      expect(outcome.status).toBe("noop");
      expectNoReasonKey(outcome);
    });
  }

  it("never carries a non-string reason through as a non-string value", () => {
    // Guards the union's declared type: `reason?: string`. A carried number or
    // object would satisfy a naive falsiness check but break every consumer.
    for (const [, document] of omittedReasons) {
      const outcome = parseAgentResult(document);
      const carried = (outcome as { reason?: unknown }).reason;
      expect(carried).toBeUndefined();
    }
  });

  it("does not serialize an empty reason for a whitespace-only document reason", () => {
    const outcome = parseAgentResult('{"status":"noop","reason":"   "}');
    expect(JSON.parse(JSON.stringify(outcome))).toEqual({ status: "noop" });
  });
});

describe("parseAgentResult: a reason on any other status changes nothing", () => {
  it("parses a done document with a reason exactly as it would without one", () => {
    const withReason = parseAgentResult(
      '{"status":"done","summary":"shipped the fix","reason":"why not"}',
    );
    const without = parseAgentResult(
      '{"status":"done","summary":"shipped the fix"}',
    );
    const done = asDone(withReason);
    expect(done.summary).toBe("shipped the fix");
    expectNoReasonKey(withReason);
    expect(withReason).toEqual(without);
  });

  it("parses a blocked document with a reason exactly as it would without one", () => {
    const withReason = parseAgentResult(
      '{"status":"blocked","questions":"which database?","reason":"why not"}',
    );
    const without = parseAgentResult(
      '{"status":"blocked","questions":"which database?"}',
    );
    const blocked = asBlocked(withReason);
    expect(blocked.questions).toBe("which database?");
    expectNoReasonKey(withReason);
    expect(withReason).toEqual(without);
  });

  it("parses a failed document with a reason exactly as it would without one", () => {
    const withReason = parseAgentResult(
      '{"status":"failed","error":"the build broke","reason":"why not"}',
    );
    const without = parseAgentResult(
      '{"status":"failed","error":"the build broke"}',
    );
    const failed = asFailed(withReason);
    expect(failed.error).toBe("the build broke");
    expectNoReasonKey(withReason);
    expect(withReason).toEqual(without);
  });

  it("does not let a reason rescue a done document that is otherwise fine", () => {
    // Adding a reason must not change the summary defaulting either.
    const outcome = asDone(parseAgentResult('{"status":"done","reason":"hi"}'));
    expect(outcome.summary).toBe("");
    expectNoReasonKey(outcome);
  });

  it("does not let a reason substitute for the field a status requires", () => {
    // blocked has no questions; a reason must not stand in for it.
    const outcome = asFailed(
      parseAgentResult('{"status":"blocked","reason":"I had my reasons"}'),
    );
    expect(typeof outcome.error).toBe("string");
    expect(outcome.error.length).toBeGreaterThan(0);
  });

  it("does not carry a reason onto the failed outcome it synthesizes for a bad document", () => {
    const outcome = parseAgentResult('{"status":"nonsense","reason":"because"}');
    expect(outcome.status).toBe("failed");
    expectNoReasonKey(outcome);
  });
});

describe("parseAgentResult: pre-existing contract must not regress", () => {
  const malformed: Array<[label: string, raw: string]> = [
    ["an empty string", ""],
    ["only whitespace", "   \n\t "],
    ["plain prose", "I could not find the file."],
    ["truncated JSON", '{"status":"done","summary":"half a doc'],
    ["a bare JSON number", "42"],
    ["a bare JSON string", '"done"'],
    ["a bare JSON boolean", "true"],
    ["JSON null", "null"],
    ["an empty array", "[]"],
    ["an array of result documents", '[{"status":"noop"}]'],
    ["an empty object", "{}"],
    ["an object with no status", '{"summary":"did a thing"}'],
    ["a null status", '{"status":null}'],
    ["a numeric status", '{"status":7}'],
    ["an object status", '{"status":{"status":"noop"}}'],
    ["an array status", '{"status":["noop"]}'],
    ["an unknown status string", '{"status":"skipped"}'],
    ["an empty status string", '{"status":""}'],
    ["a wrong-case status", '{"status":"NOOP"}'],
    ["a padded status string", '{"status":" noop "}'],
    ["blocked with no questions", '{"status":"blocked"}'],
    ["blocked with null questions", '{"status":"blocked","questions":null}'],
    ["blocked with numeric questions", '{"status":"blocked","questions":3}'],
    ["blocked with array questions", '{"status":"blocked","questions":["a"]}'],
    ["failed with no error", '{"status":"failed"}'],
    ["failed with null error", '{"status":"failed","error":null}'],
    ["failed with numeric error", '{"status":"failed","error":500}'],
    ["failed with object error", '{"status":"failed","error":{"msg":"x"}}'],
  ];

  for (const [label, raw] of malformed) {
    it(`reports a failed outcome describing the problem for ${label}`, () => {
      const outcome = asFailed(parseAgentResult(raw));
      expect(typeof outcome.error).toBe("string");
      expect(outcome.error.trim().length).toBeGreaterThan(0);
    });
  }

  it("never throws for any malformed input", () => {
    for (const [, raw] of malformed) {
      expect(() => parseAgentResult(raw)).not.toThrow();
    }
  });

  it("defaults a missing summary on done to the empty string", () => {
    const outcome = asDone(parseAgentResult('{"status":"done"}'));
    expect(outcome.summary).toBe("");
  });

  it("defaults an empty summary on done to the empty string", () => {
    const outcome = asDone(parseAgentResult('{"status":"done","summary":""}'));
    expect(outcome.summary).toBe("");
  });

  it("defaults a null summary on done to the empty string", () => {
    const outcome = asDone(parseAgentResult('{"status":"done","summary":null}'));
    expect(outcome.summary).toBe("");
  });

  it("defaults a numeric summary on done to the empty string", () => {
    const outcome = asDone(parseAgentResult('{"status":"done","summary":12}'));
    expect(outcome.summary).toBe("");
  });

  it("defaults an object summary on done to the empty string", () => {
    const outcome = asDone(
      parseAgentResult('{"status":"done","summary":{"text":"x"}}'),
    );
    expect(outcome.summary).toBe("");
  });

  it("keeps a real summary on done", () => {
    const outcome = asDone(
      parseAgentResult('{"status":"done","summary":"added the retry"}'),
    );
    expect(outcome.summary).toBe("added the retry");
  });

  it("keeps questions on a well-formed blocked document", () => {
    const outcome = asBlocked(
      parseAgentResult('{"status":"blocked","questions":"which env?"}'),
    );
    expect(outcome.questions).toBe("which env?");
  });

  it("keeps the error on a well-formed failed document", () => {
    const outcome = asFailed(
      parseAgentResult('{"status":"failed","error":"tsc exited 2"}'),
    );
    expect(outcome.error).toBe("tsc exited 2");
  });
});

describe("parseAgentResult: determinism", () => {
  it("returns an equal outcome for repeated calls with the same input", () => {
    const documents = [
      '{"status":"noop"}',
      '{"status":"noop","reason":"  nothing to do  "}',
      '{"status":"noop","reason":"   "}',
      '{"status":"noop","reason":9}',
      '{"status":"done","summary":"x","reason":"y"}',
      '{"status":"blocked","questions":"q"}',
      '{"status":"failed","error":"e"}',
      "not json at all",
    ];
    for (const document of documents) {
      expect(parseAgentResult(document)).toEqual(parseAgentResult(document));
    }
  });
});

/*
 * Cases deliberately NOT asserted, because the spec is silent or ambiguous:
 *
 * - Exact wording of the `error` string on a failed outcome synthesized from a
 *   malformed document. The facade says only that it "describes the problem",
 *   so these tests assert a non-empty string and nothing more.
 * - Whether a `done` document's optional `type` is validated against a list of
 *   conventional-commit types, trimmed, or dropped when it is not a string.
 *   The facade documents `type?: string` but the spec says nothing about how it
 *   is parsed, so no oracle exists here.
 * - Whether unknown extra fields on a well-formed document (for example
 *   `{"status":"noop","note":"hi"}`) are dropped or carried. The spec says a
 *   noop "needs nothing else" but does not say what happens to extras.
 * - Whether a `reason` whose whitespace is exotic (U+00A0, U+3000, zero-width
 *   characters) counts as "only whitespace". The spec says "only whitespace"
 *   without naming a definition, so only ASCII whitespace is exercised above.
 * - Whether text surrounding a JSON document (log noise, markdown fences) is
 *   recovered. The spec describes that mining only for `describeSilentRun` and
 *   `resultFromJson` reading stdout, not for parseAgentResult reading the
 *   result document.
 * - Truncation of a long reason. The 500-character bound is specified for
 *   describeSilentRun's output, not for a reason the agent wrote itself, so no
 *   truncation is asserted at this layer.
 */
