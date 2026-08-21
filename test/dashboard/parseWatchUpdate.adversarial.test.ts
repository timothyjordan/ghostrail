import { describe, expect, it } from "vitest";
import { parseWatchUpdate } from "../../src/dashboard/routes.js";

/**
 * Oracle: specs/cross-ghostrail-dashboard.spec.md, section `parseWatchUpdate`.
 *
 *   "Parses the write body: JSON with a string `path` and a boolean `watch`.
 *    Returns `undefined` for anything else, which the route answers with 400:
 *    unparseable JSON, a non-object, a missing or non-string `path`, a missing
 *    or non-boolean `watch`. An empty `path` is rejected too, since it can
 *    never match a registered ghostrail and accepting it would only produce a
 *    confusing 404. Never throws. Deterministic."
 *
 * So `path` is validated as "a non-empty string" and nothing more: no trimming,
 * no shape rules, no filesystem meaning. `watch` is validated as "a boolean"
 * and nothing more: no truthiness, no "true"/"false" strings, no 0/1.
 */

describe("parseWatchUpdate: bodies it accepts", () => {
  it("parses a string path and a true watch", () => {
    expect(parseWatchUpdate('{"path":"/home/me/repo","watch":true}')).toEqual({
      path: "/home/me/repo",
      watch: true,
    });
  });

  it("parses a false watch, which is the whole point of the route", () => {
    expect(parseWatchUpdate('{"path":"/home/me/repo","watch":false}')).toEqual({
      path: "/home/me/repo",
      watch: false,
    });
  });

  it("does not care what order the two fields arrive in", () => {
    expect(parseWatchUpdate('{"watch":false,"path":"/a"}')).toEqual({
      path: "/a",
      watch: false,
    });
  });

  it("accepts the JSON whitespace a pretty-printed body carries", () => {
    const body = '\n  {\n    "path" : "/a" ,\n    "watch" : true\n  }\n';
    expect(parseWatchUpdate(body)).toEqual({ path: "/a", watch: true });
  });

  // `path` is only ever compared to a registered ghostrail path, so any
  // non-empty string is a legitimate value to hand back. The spec rejects
  // exactly one string: the empty one.
  it.each([
    ["a single space", " "],
    ["spaces in the path", "/home/me/my repo"],
    ["unicode", "/home/mé/ghostrail-✅"],
    ["a newline", "/home/me/repo\nrm -rf /"],
    ["a tab", "/home/me/\trepo"],
    ["a relative path", "./repo"],
    ["a bare name", "repo"],
    ["a windows path", "C:\\repos\\ghostrail"],
    ["a NUL byte", "/home/me/repo\u0000"],
    ["an emoji", "👻🚂"],
  ])("accepts %s as a path", (_label, path) => {
    expect(parseWatchUpdate(JSON.stringify({ path, watch: true }))).toEqual({
      path,
      watch: true,
    });
  });

  it("accepts a very large body", () => {
    const path = `/${"a".repeat(200_000)}`;
    const parsed = parseWatchUpdate(JSON.stringify({ path, watch: false }));
    expect(parsed).toEqual({ path, watch: false });
  });
});

describe("parseWatchUpdate: unparseable JSON", () => {
  it.each([
    ["an empty body", ""],
    ["whitespace only", "   \n\t "],
    ["plain prose", "not json"],
    ["a truncated object", '{"path":"/a","watch":true'],
    ["an unquoted key", "{path:'/a',watch:true}"],
    ["a trailing comma", '{"path":"/a","watch":true,}'],
    ["single quotes", "{'path':'/a','watch':true}"],
    ["NaN, which JSON has no literal for", '{"path":"/a","watch":NaN}'],
    ["the literal undefined", "undefined"],
    ["a JS expression", '({"path":"/a","watch":true})'],
    ["two objects", '{"path":"/a","watch":true}{"path":"/b","watch":true}'],
    ["a form-encoded body", "path=%2Fa&watch=true"],
  ])("returns undefined for %s", (_label, body) => {
    expect(parseWatchUpdate(body)).toBeUndefined();
  });
});

describe("parseWatchUpdate: JSON that is not an object", () => {
  it.each([
    ["an empty array", "[]"],
    ["an array of the fields", '["/a",true]'],
    ["an array wrapping the object", '[{"path":"/a","watch":true}]'],
    ["a string", '"/a"'],
    ["a number", "5"],
    ["zero", "0"],
    ["true", "true"],
    ["false", "false"],
    ["null", "null"],
  ])("returns undefined for %s", (_label, body) => {
    expect(parseWatchUpdate(body)).toBeUndefined();
  });
});

describe("parseWatchUpdate: a missing or non-string path", () => {
  it("returns undefined for an object with neither field", () => {
    expect(parseWatchUpdate("{}")).toBeUndefined();
  });

  it("returns undefined when path is missing", () => {
    expect(parseWatchUpdate('{"watch":true}')).toBeUndefined();
  });

  it("returns undefined when path is explicitly null", () => {
    expect(parseWatchUpdate('{"path":null,"watch":true}')).toBeUndefined();
  });

  it.each([
    ["a number", "1"],
    ["a float", "1.5"],
    ["a boolean", "true"],
    ["an object", '{"toString":"/a"}'],
    ["an array", '["/a"]'],
    ["an empty object", "{}"],
    ["an empty array", "[]"],
  ])("returns undefined when path is %s", (_label, pathJson) => {
    expect(parseWatchUpdate(`{"path":${pathJson},"watch":true}`)).toBeUndefined();
  });

  // Called out explicitly by the spec: an empty path "can never match a
  // registered ghostrail and accepting it would only produce a confusing 404".
  it("returns undefined for an empty string path", () => {
    expect(parseWatchUpdate('{"path":"","watch":true}')).toBeUndefined();
  });

  it("returns undefined for an empty string path with watch false too", () => {
    expect(parseWatchUpdate('{"path":"","watch":false}')).toBeUndefined();
  });
});

describe("parseWatchUpdate: a missing or non-boolean watch", () => {
  it("returns undefined when watch is missing", () => {
    expect(parseWatchUpdate('{"path":"/a"}')).toBeUndefined();
  });

  it.each([
    ['the string "true"', '"true"'],
    ['the string "false"', '"false"'],
    ["the empty string", '""'],
    ["the number 1", "1"],
    ["the number 0", "0"],
    ["null", "null"],
    ["an array", "[true]"],
    ["an object", '{"watch":true}'],
  ])("returns undefined when watch is %s", (_label, watchJson) => {
    expect(parseWatchUpdate(`{"path":"/a","watch":${watchJson}}`)).toBeUndefined();
  });

  it("returns undefined when both fields are the wrong type", () => {
    expect(parseWatchUpdate('{"path":7,"watch":"yes"}')).toBeUndefined();
  });
});

describe("parseWatchUpdate: extra keys", () => {
  // Spec ambiguity: the spec lists the rejection reasons (unparseable, non-
  // object, bad path, bad watch, empty path) and does not mention unknown
  // keys, but it also never says a body carrying them is accepted and the two
  // known fields taken. Both a strict reject and a lenient pick-two reading
  // fit the text, so there is no oracle here.
  // The spec now fixes this: unknown keys are ignored and do not survive, so a
  // later dashboard sending an extra field cannot break an older server.
  it("ignores unknown keys and does not carry them through", () => {
    const out = parseWatchUpdate('{"path":"/a","watch":true,"start":true}');
    expect(out).toEqual({ path: "/a", watch: true });
    expect(Object.keys(out ?? {}).sort()).toEqual(["path", "watch"]);
  });
});

describe("parseWatchUpdate: never throws, deterministic", () => {
  const bodies = [
    "",
    "not json",
    "null",
    "[]",
    "{}",
    '{"path":"/a","watch":true}',
    '{"path":"","watch":true}',
    '{"path":"/a","watch":"true"}',
    '{"path":"\\u0000","watch":false}',
    `{"path":"/a","watch":true,"big":"${"x".repeat(100_000)}"}`,
    "[".repeat(2000) + "]".repeat(2000),
    '{"__proto__":{"polluted":true},"path":"/a","watch":true}',
  ];

  it.each(bodies.map((body, i): [number, string] => [i, body]))(
    "never throws on body #%i",
    (_i, body) => {
      expect(() => parseWatchUpdate(body)).not.toThrow();
    },
  );

  it("returns an equal result for the same body every time", () => {
    for (const body of bodies) {
      expect(parseWatchUpdate(body)).toEqual(parseWatchUpdate(body));
    }
  });

  it("does not let a `__proto__` key in the body pollute Object.prototype", () => {
    parseWatchUpdate('{"__proto__":{"polluted":true},"path":"/a","watch":true}');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});
