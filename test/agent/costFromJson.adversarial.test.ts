import { describe, expect, it } from "vitest";

import { costFromJson } from "../../src/agent/failure.js";

/**
 * Adversarial tests for `costFromJson`, written from the spec only.
 *
 * Spec contract:
 * - Reads `total_cost_usd` out of the agent's output envelope.
 * - Tries the whole text as JSON first (`--output-format json`), then the last
 *   non-empty line (`stream-json`, JSONL with the envelope last).
 * - Returns the number when it is finite and zero or more, including `0`.
 * - Returns undefined when absent, not a number, NaN, infinite, or negative.
 * - Never throws, for any input string.
 * - Reads only `total_cost_usd`; no other field affects the answer.
 */

/** Distinguishes a returned `0` from `undefined` without Object.is traps. */
function isZero(value: number | undefined): boolean {
  return value === 0;
}

describe("costFromJson: whole-text envelope (--output-format json)", () => {
  it("returns the cost from a single-line envelope", () => {
    expect(costFromJson('{"result":"done","total_cost_usd":1.23}')).toBe(1.23);
  });

  it("returns the cost from a pretty-printed multi-line envelope, whose last line is not JSON on its own", () => {
    const stdout = [
      "{",
      '  "type": "result",',
      '  "result": "wrote the file",',
      '  "total_cost_usd": 0.4207',
      "}",
    ].join("\n");
    expect(costFromJson(stdout)).toBe(0.4207);
  });

  it("tolerates surrounding whitespace and trailing newlines around the envelope", () => {
    expect(costFromJson('\n\n  {"total_cost_usd": 2.5}  \n\n')).toBe(2.5);
  });

  it("returns a cost of exactly 0 as a reported cost, not as a miss", () => {
    const cost = costFromJson('{"total_cost_usd":0}');
    expect(cost).toBeDefined();
    expect(cost).not.toBeUndefined();
    expect(isZero(cost)).toBe(true);
  });

  it("returns a very small positive cost", () => {
    expect(costFromJson('{"total_cost_usd":1e-9}')).toBe(1e-9);
  });

  it("returns a large but finite cost", () => {
    expect(costFromJson('{"total_cost_usd":1.7976931348623157e308}')).toBe(1.7976931348623157e308);
  });

  it("returns an integer-valued cost", () => {
    expect(costFromJson('{"total_cost_usd":7}')).toBe(7);
  });
});

describe("costFromJson: last non-empty line (stream-json / JSONL)", () => {
  it("reads the envelope from the last non-empty line of a JSONL stream", () => {
    const stdout = [
      '{"type":"system","subtype":"init"}',
      '{"type":"assistant","message":{"content":"working"}}',
      '{"type":"result","result":"done","total_cost_usd":0.87}',
      "",
    ].join("\n");
    expect(costFromJson(stdout)).toBe(0.87);
  });

  it("skips trailing blank lines to find the final envelope", () => {
    const stdout = '{"type":"system"}\n{"type":"result","total_cost_usd":3.5}\n\n\n';
    expect(costFromJson(stdout)).toBe(3.5);
  });

  it("uses the last envelope, not an earlier line that also carries a cost", () => {
    const stdout = [
      '{"type":"partial","total_cost_usd":0.01}',
      '{"type":"partial","total_cost_usd":0.02}',
      '{"type":"result","total_cost_usd":9.99}',
    ].join("\n");
    expect(costFromJson(stdout)).toBe(9.99);
  });

  it("returns 0 from a JSONL final envelope reporting no spend", () => {
    const stdout = '{"type":"system"}\n{"type":"result","total_cost_usd":0}\n';
    const cost = costFromJson(stdout);
    expect(cost).toBeDefined();
    expect(isZero(cost)).toBe(true);
  });

  it("returns undefined when only a non-final line carries the cost", () => {
    const stdout = [
      '{"type":"partial","total_cost_usd":4.2}',
      '{"type":"result","result":"done"}',
    ].join("\n");
    expect(costFromJson(stdout)).toBeUndefined();
  });

  it("returns undefined when the last non-empty line is not JSON", () => {
    const stdout = '{"type":"result","total_cost_usd":4.2}\nnot json at all\n';
    expect(costFromJson(stdout)).toBeUndefined();
  });
});

describe('costFromJson: values that mean "not knowing"', () => {
  it("returns undefined when the field is absent", () => {
    expect(costFromJson('{"result":"done","duration_ms":12}')).toBeUndefined();
  });

  it("returns undefined for an empty envelope object", () => {
    expect(costFromJson("{}")).toBeUndefined();
  });

  it("returns undefined when the field is null", () => {
    expect(costFromJson('{"total_cost_usd":null}')).toBeUndefined();
  });

  it("returns undefined for a numeric string, without coercing it", () => {
    expect(costFromJson('{"total_cost_usd":"1.5"}')).toBeUndefined();
  });

  it("returns undefined for an empty string value, which coerces to 0", () => {
    expect(costFromJson('{"total_cost_usd":""}')).toBeUndefined();
  });

  it("returns undefined for a boolean value, which coerces to 1", () => {
    expect(costFromJson('{"total_cost_usd":true}')).toBeUndefined();
  });

  it("returns undefined for `false`, which coerces to 0", () => {
    expect(costFromJson('{"total_cost_usd":false}')).toBeUndefined();
  });

  it("returns undefined for an array value, even a single-number one", () => {
    expect(costFromJson('{"total_cost_usd":[1.5]}')).toBeUndefined();
  });

  it("returns undefined for an empty array, which coerces to 0", () => {
    expect(costFromJson('{"total_cost_usd":[]}')).toBeUndefined();
  });

  it("returns undefined for an object value", () => {
    expect(costFromJson('{"total_cost_usd":{"amount":1.5}}')).toBeUndefined();
  });

  it("returns undefined for a positive infinity produced by an overflowing literal", () => {
    expect(costFromJson('{"total_cost_usd":1e999}')).toBeUndefined();
  });

  it("returns undefined for a negative infinity produced by an overflowing literal", () => {
    expect(costFromJson('{"total_cost_usd":-1e999}')).toBeUndefined();
  });

  it("returns undefined for a negative cost", () => {
    expect(costFromJson('{"total_cost_usd":-0.5}')).toBeUndefined();
  });

  it("returns undefined for a large negative cost", () => {
    expect(costFromJson('{"total_cost_usd":-1000000}')).toBeUndefined();
  });

  it("returns undefined for a negative cost on the last JSONL line", () => {
    const stdout = '{"type":"system"}\n{"type":"result","total_cost_usd":-1}\n';
    expect(costFromJson(stdout)).toBeUndefined();
  });
});

describe("costFromJson: reads only total_cost_usd", () => {
  it("ignores similarly named sibling fields", () => {
    const stdout = JSON.stringify({
      cost_usd: 9,
      total_cost: 8,
      totalCostUsd: 7,
      total_cost_usd_estimate: 6,
    });
    expect(costFromJson(stdout)).toBeUndefined();
  });

  it("does not reach into nested objects for the field", () => {
    const stdout = JSON.stringify({
      type: "result",
      usage: { total_cost_usd: 7 },
    });
    expect(costFromJson(stdout)).toBeUndefined();
  });

  it("returns the envelope value even when other fields are hostile", () => {
    const stdout = JSON.stringify({
      result: '{"total_cost_usd": 999}',
      is_error: true,
      subtype: "error_max_turns",
      total_cost_usd: 0.25,
    });
    expect(costFromJson(stdout)).toBe(0.25);
  });

  it("is unaffected by a missing result field", () => {
    expect(costFromJson('{"total_cost_usd":0.5}')).toBe(0.5);
  });
});

describe("costFromJson: never throws", () => {
  const hostileInputs: readonly string[] = [
    "",
    " ",
    "\n",
    "\n\n\n",
    "\t \r\n",
    "null",
    "true",
    "false",
    "123",
    '"just a string"',
    "[]",
    "[1,2,3]",
    "{",
    "}",
    '{"total_cost_usd":}',
    "{total_cost_usd: 1.5}",
    "{'total_cost_usd': 1.5}",
    '{"total_cost_usd":NaN}',
    '{"total_cost_usd":Infinity}',
    '{"total_cost_usd":-Infinity}',
    '{"total_cost_usd":undefined}',
    "Error: the agent exploded",
    "Traceback:\n  line 1\n  line 2",
    "not json 🙂",
    '{"__proto__":{"total_cost_usd":5}}',
    '{"constructor":{"prototype":{"total_cost_usd":5}}}',
    `{"deep":${"[".repeat(200)}${"]".repeat(200)}}`,
    `{"pad":"${"x".repeat(100000)}"}`,
  ];

  const parseableButUnusable: readonly string[] = [
    '{"total_cost_usd":1.5}extra trailing garbage',
    '{"total_cost_usd":1.5}\n{"broken":',
  ];

  for (const input of hostileInputs) {
    it(`does not throw for ${JSON.stringify(input.slice(0, 40))}`, () => {
      expect(() => costFromJson(input)).not.toThrow();
    });
  }

  for (const input of parseableButUnusable) {
    it(`does not throw for malformed tail ${JSON.stringify(input.slice(0, 40))}`, () => {
      expect(() => costFromJson(input)).not.toThrow();
    });
  }

  it("returns undefined for every hostile input, none of which carries a usable envelope cost", () => {
    for (const input of hostileInputs) {
      expect(costFromJson(input)).toBeUndefined();
    }
  });

  it("does not throw when the parsed payload is JSON null", () => {
    expect(() => costFromJson("null")).not.toThrow();
    expect(costFromJson("null")).toBeUndefined();
  });

  it("does not throw when the parsed payload is a JSON primitive", () => {
    expect(costFromJson("123")).toBeUndefined();
    expect(costFromJson('"total_cost_usd"')).toBeUndefined();
    expect(costFromJson("true")).toBeUndefined();
  });

  it("does not treat a prototype-shaped key as the envelope cost", () => {
    expect(costFromJson('{"__proto__":{"total_cost_usd":5}}')).toBeUndefined();
  });
});

describe("costFromJson: purity", () => {
  it("returns the same answer for repeated calls with the same input", () => {
    const stdout = '{"type":"system"}\n{"type":"result","total_cost_usd":1.5}';
    const first = costFromJson(stdout);
    const second = costFromJson(stdout);
    const third = costFromJson(stdout);
    expect(first).toBe(1.5);
    expect(second).toBe(first);
    expect(third).toBe(first);
  });

  it("does not mutate the input string", () => {
    const stdout = '{"total_cost_usd":1.5}\n';
    const copy = `${stdout}`;
    costFromJson(stdout);
    expect(stdout).toBe(copy);
  });
});
