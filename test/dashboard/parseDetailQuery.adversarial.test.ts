import { describe, expect, it } from "vitest";
import { parseDetailQuery } from "../../src/dashboard/routes.js";

/**
 * Oracle: .testbotpro/specs/parseDetailQuery.md, plus the doc comment on the
 * exported declaration in the facade.
 *
 * - Reads `path` and one other required parameter (`run` or `hash`) out of a
 *   detail request's query string.
 * - Returns `{ path, value }` with both strings unchanged when both are
 *   present and non-empty.
 * - Returns undefined when either is absent, and when either is present but
 *   empty.
 * - Reads the FIRST value for a repeated parameter.
 * - Passes values through byte for byte (spaces, non-ASCII, URL-meaningful
 *   characters once decoded).
 * - Total (never throws), pure (never mutates the params it is given).
 * - Ignores unrelated parameters such as `token`.
 * - Does not validate the shape of the value it returns.
 *
 * These tests assert the spec only. No implementation was read.
 */

const KEYS = ["run", "hash"] as const;
type Key = (typeof KEYS)[number];

/** Snapshot of a URLSearchParams as an ordered list of entries. */
function snapshot(params: URLSearchParams): Array<[string, string]> {
  return [...params.entries()];
}

describe("parseDetailQuery: both parameters supplied", () => {
  for (const key of KEYS) {
    it(`returns { path, value } carrying both strings unchanged for key "${key}"`, () => {
      const params = new URLSearchParams();
      params.set("path", "github.com/owner/name");
      params.set(key, `value-for-${key}`);

      expect(parseDetailQuery(params, key)).toEqual({
        path: "github.com/owner/name",
        value: `value-for-${key}`,
      });
    });

    it(`reads the value from "${key}" and not from the other key`, () => {
      const other: Key = key === "run" ? "hash" : "run";
      const params = new URLSearchParams();
      params.set("path", "/abs/path/to/ghostrail");
      params.set(key, "wanted");
      params.set(other, "unwanted");

      expect(parseDetailQuery(params, key)).toEqual({
        path: "/abs/path/to/ghostrail",
        value: "wanted",
      });
    });

    it(`returns exactly the two keys "path" and "value" for key "${key}"`, () => {
      const params = new URLSearchParams();
      params.set("path", "p");
      params.set(key, "v");

      const result = parseDetailQuery(params, key);
      expect(result).toBeDefined();
      expect(Object.keys(result as object).sort()).toEqual(["path", "value"]);
    });
  }

  it("accepts a path built from a URL query string with slashes intact", () => {
    const params = new URLSearchParams("path=github.com%2Fowner%2Fname&run=2026-08-23T00-00-00");

    expect(parseDetailQuery(params, "run")).toEqual({
      path: "github.com/owner/name",
      value: "2026-08-23T00-00-00",
    });
  });
});

describe("parseDetailQuery: missing parameters", () => {
  for (const key of KEYS) {
    it(`returns undefined when "path" is absent (key "${key}")`, () => {
      const params = new URLSearchParams();
      params.set(key, "present");

      expect(parseDetailQuery(params, key)).toBeUndefined();
    });

    it(`returns undefined when "${key}" is absent`, () => {
      const params = new URLSearchParams();
      params.set("path", "github.com/owner/name");

      expect(parseDetailQuery(params, key)).toBeUndefined();
    });

    it(`returns undefined when both are absent (key "${key}")`, () => {
      expect(parseDetailQuery(new URLSearchParams(), key)).toBeUndefined();
    });

    it(`returns undefined when only the other key is present (key "${key}")`, () => {
      const other: Key = key === "run" ? "hash" : "run";
      const params = new URLSearchParams();
      params.set("path", "github.com/owner/name");
      params.set(other, "present");

      expect(parseDetailQuery(params, key)).toBeUndefined();
    });
  }
});

describe("parseDetailQuery: empty parameters", () => {
  for (const key of KEYS) {
    it(`returns undefined when "path" is present but empty (key "${key}")`, () => {
      const params = new URLSearchParams();
      params.set("path", "");
      params.set(key, "present");

      expect(parseDetailQuery(params, key)).toBeUndefined();
    });

    it(`returns undefined when "${key}" is present but empty`, () => {
      const params = new URLSearchParams();
      params.set("path", "github.com/owner/name");
      params.set(key, "");

      expect(parseDetailQuery(params, key)).toBeUndefined();
    });

    it(`returns undefined when both are present but empty (key "${key}")`, () => {
      const params = new URLSearchParams();
      params.set("path", "");
      params.set(key, "");

      expect(parseDetailQuery(params, key)).toBeUndefined();
    });

    it(`returns undefined for a bare "path=&${key}=" query string`, () => {
      const params = new URLSearchParams(`path=&${key}=`);

      expect(parseDetailQuery(params, key)).toBeUndefined();
    });

    it(`returns undefined for a valueless "path&${key}" query string`, () => {
      // `path` and `${key}` with no `=` both parse to the empty string.
      const params = new URLSearchParams(`path&${key}`);

      expect(parseDetailQuery(params, key)).toBeUndefined();
    });
  }

  it("does not substitute a default or an empty string for a missing path", () => {
    const params = new URLSearchParams();
    params.set("run", "r1");

    const result = parseDetailQuery(params, "run");
    expect(result).toBeUndefined();
    // Explicitly not a result carrying an empty or defaulted path.
    expect(result).not.toEqual({ path: "", value: "r1" });
  });

  it("does not substitute a default or an empty string for a missing value", () => {
    const params = new URLSearchParams();
    params.set("path", "p");

    const result = parseDetailQuery(params, "hash");
    expect(result).toBeUndefined();
    expect(result).not.toEqual({ path: "p", value: "" });
  });
});

describe("parseDetailQuery: repeated parameters take the first value", () => {
  for (const key of KEYS) {
    it(`uses the FIRST "path" when it is supplied twice (key "${key}")`, () => {
      const params = new URLSearchParams();
      params.append("path", "first");
      params.append("path", "second");
      params.set(key, "v");

      expect(parseDetailQuery(params, key)).toEqual({
        path: "first",
        value: "v",
      });
    });

    it(`uses the FIRST "${key}" when it is supplied twice`, () => {
      const params = new URLSearchParams();
      params.set("path", "p");
      params.append(key, "first");
      params.append(key, "second");

      expect(parseDetailQuery(params, key)).toEqual({
        path: "p",
        value: "first",
      });
    });

    it(`uses the FIRST value even when it is empty and a later one is not (key "${key}", path)`, () => {
      // The first `path` is empty, so the request is missing its selector.
      // Taking a later non-empty value would let a duplicate smuggle a path
      // past a caller that checked the first.
      const params = new URLSearchParams();
      params.append("path", "");
      params.append("path", "smuggled");
      params.set(key, "v");

      expect(parseDetailQuery(params, key)).toBeUndefined();
    });

    it(`uses the FIRST value even when it is empty and a later one is not (key "${key}")`, () => {
      const params = new URLSearchParams();
      params.set("path", "p");
      params.append(key, "");
      params.append(key, "smuggled");

      expect(parseDetailQuery(params, key)).toBeUndefined();
    });

    it(`uses the first of three repeated values (key "${key}")`, () => {
      const params = new URLSearchParams(`path=a&path=b&path=c&${key}=one&${key}=two&${key}=three`);

      expect(parseDetailQuery(params, key)).toEqual({
        path: "a",
        value: "one",
      });
    });

    it(`takes the first "path" even when it appears after the ${key} parameter`, () => {
      const params = new URLSearchParams(`${key}=v&path=first&path=second`);

      expect(parseDetailQuery(params, key)).toEqual({
        path: "first",
        value: "v",
      });
    });
  }
});

describe("parseDetailQuery: byte for byte pass-through", () => {
  const paths = [
    "github.com/owner/name",
    "/home/timothy/Development/Projects/ghost rail",
    "/tmp/ghostrail with spaces/and more",
    "/srv/ghostrail/ünïcödé/日本語/emoji-🚀",
    "github.com/owner/name?query=1&other=2",
    "/path/with#hash/and?question",
    "/path/with%20literal%20percents",
    "/path/with+plus+signs",
    "/path/with=equals&ampersand",
    "  leading and trailing spaces  ",
    "/path/with\nnewline",
    "/path/with\ttab",
    "/path/with\"quotes\"and'apostrophes'",
    "/path/with/../dot/../segments",
    "\\\\server\\share\\windows",
    "a".repeat(4096),
  ];

  for (const key of KEYS) {
    for (const path of paths) {
      it(`passes path ${JSON.stringify(path)} through unchanged (key "${key}")`, () => {
        const params = new URLSearchParams();
        params.set("path", path);
        params.set(key, "v");

        const result = parseDetailQuery(params, key);
        expect(result).toBeDefined();
        expect(result?.path).toBe(path);
      });
    }
  }

  const values = [
    "2026-08-23T15-12-00-000Z",
    "a".repeat(64),
    "value with spaces",
    "vàlüé-with-ünïcödé-日本語-🚀",
    "value&with=url?meta#chars",
    "value/with/slashes",
    "value%2Fencoded",
    "value+with+pluses",
    "\n",
    "\t",
    " ",
    "0",
    "false",
    "null",
    "undefined",
  ];

  for (const key of KEYS) {
    for (const value of values) {
      it(`passes ${key} value ${JSON.stringify(value)} through unchanged`, () => {
        const params = new URLSearchParams();
        params.set("path", "p");
        params.set(key, value);

        const result = parseDetailQuery(params, key);
        expect(result).toBeDefined();
        expect(result?.value).toBe(value);
      });
    }
  }

  it("treats a whitespace-only value as non-empty and returns it unchanged", () => {
    // The spec rejects only the EMPTY string. Whitespace is a value, and
    // trimming it away would be a transformation the spec does not permit.
    const params = new URLSearchParams();
    params.set("path", "   ");
    params.set("run", "\t\n ");

    expect(parseDetailQuery(params, "run")).toEqual({
      path: "   ",
      value: "\t\n ",
    });
  });

  it("survives a round trip through a real URL query string", () => {
    const path = "/srv/ghost rail/ünïcödé & friends?x=1#frag";
    const value = "run id/with slashes & 100%";
    const url = new URL("http://127.0.0.1:4321/api/run");
    url.searchParams.set("path", path);
    url.searchParams.set("run", value);

    const reparsed = new URL(url.toString()).searchParams;
    expect(parseDetailQuery(reparsed, "run")).toEqual({ path, value });
  });
});

describe("parseDetailQuery: unrelated parameters are ignored", () => {
  for (const key of KEYS) {
    it(`ignores a "token" parameter (key "${key}")`, () => {
      const withToken = new URLSearchParams();
      withToken.set("path", "p");
      withToken.set(key, "v");
      withToken.set("token", "secret");

      const without = new URLSearchParams();
      without.set("path", "p");
      without.set(key, "v");

      expect(parseDetailQuery(withToken, key)).toEqual(parseDetailQuery(without, key));
      expect(parseDetailQuery(withToken, key)).toEqual({
        path: "p",
        value: "v",
      });
    });

    it(`ignores many unrelated parameters, including empty ones (key "${key}")`, () => {
      const params = new URLSearchParams();
      params.set("token", "");
      params.set("watch", "true");
      params.set("", "blank-key");
      params.set("PATH", "uppercase-decoy");
      params.append("path", "real");
      params.set(key, "v");
      params.set("zzz", "trailing");

      expect(parseDetailQuery(params, key)).toEqual({
        path: "real",
        value: "v",
      });
    });

    it(`does not fall back to a case-variant key (key "${key}")`, () => {
      // Query parameters are case sensitive; `PATH` is a different key.
      const params = new URLSearchParams();
      params.set("PATH", "p");
      params.set(key, "v");

      expect(parseDetailQuery(params, key)).toBeUndefined();
    });

    it(`does not fall back to a case-variant of "${key}"`, () => {
      const params = new URLSearchParams();
      params.set("path", "p");
      params.set(key.toUpperCase(), "v");

      expect(parseDetailQuery(params, key)).toBeUndefined();
    });
  }

  it("is not confused by a parameter whose name contains the key", () => {
    const params = new URLSearchParams();
    params.set("path", "p");
    params.set("runner", "decoy");
    params.set("prerun", "decoy");

    expect(parseDetailQuery(params, "run")).toBeUndefined();
  });

  it('is not confused by a parameter whose name contains "path"', () => {
    const params = new URLSearchParams();
    params.set("pathname", "decoy");
    params.set("filepath", "decoy");
    params.set("run", "v");

    expect(parseDetailQuery(params, "run")).toBeUndefined();
  });
});

describe("parseDetailQuery: does not validate the returned value", () => {
  const unvalidatedRuns = [
    "not-a-real-run",
    "../../etc/passwd",
    "/absolute/run",
    "run id with spaces",
    "🚀",
    "-1",
    "{}",
    "a".repeat(1000),
  ];

  for (const value of unvalidatedRuns) {
    it(`returns run ${JSON.stringify(value)} without judging it`, () => {
      const params = new URLSearchParams();
      params.set("path", "p");
      params.set("run", value);

      expect(parseDetailQuery(params, "run")).toEqual({ path: "p", value });
    });
  }

  const unvalidatedHashes = [
    "not-a-hash",
    "ABCDEF", // uppercase, too short
    "g".repeat(64), // 64 chars, not hex
    "../../escape",
    "a".repeat(63), // one short of a sha256 digest
    "a".repeat(65), // one long
    "deadbeef",
    "0",
  ];

  for (const value of unvalidatedHashes) {
    it(`returns hash ${JSON.stringify(value)} without judging it`, () => {
      const params = new URLSearchParams();
      params.set("path", "p");
      params.set("hash", value);

      expect(parseDetailQuery(params, "hash")).toEqual({ path: "p", value });
    });
  }

  it("does not judge whether the path names a registered ghostrail", () => {
    const params = new URLSearchParams();
    params.set("path", "definitely/not/registered");
    params.set("run", "r");

    expect(parseDetailQuery(params, "run")).toEqual({
      path: "definitely/not/registered",
      value: "r",
    });
  });
});

describe("parseDetailQuery: totality", () => {
  const queries = [
    "",
    "?",
    "&",
    "&&&",
    "=",
    "==",
    "path",
    "path=",
    "=value",
    "path=p",
    "run=r",
    "hash=h",
    "path=p&run=r",
    "path=p&hash=h",
    "path=%",
    "path=%zz",
    "path=%E0%A4%A",
    "path=p&path=q&run=r&run=s",
    `path=${"x".repeat(10000)}`,
    "\u0000",
    "path=%00&run=%00",
    "path=p&run=r&token=t&watch=true",
  ];

  for (const key of KEYS) {
    for (const query of queries) {
      it(`never throws for query ${JSON.stringify(query)} (key "${key}")`, () => {
        const params = new URLSearchParams(query);
        let result: ReturnType<typeof parseDetailQuery>;
        expect(() => {
          result = parseDetailQuery(params, key);
        }).not.toThrow();

        if (result !== undefined) {
          expect(typeof result.path).toBe("string");
          expect(typeof result.value).toBe("string");
          expect(result.path).not.toBe("");
          expect(result.value).not.toBe("");
        }
      });
    }
  }

  it("returns either an object with two strings or undefined, never null", () => {
    const params = new URLSearchParams("path=p&run=r");
    const result = parseDetailQuery(params, "run");
    expect(result).not.toBeNull();
    expect(result).toBeTypeOf("object");
  });

  it("never throws for params built from an entries array", () => {
    const params = new URLSearchParams([
      ["path", "p"],
      ["run", "r"],
    ]);

    expect(() => parseDetailQuery(params, "run")).not.toThrow();
    expect(parseDetailQuery(params, "run")).toEqual({ path: "p", value: "r" });
  });
});

describe("parseDetailQuery: purity", () => {
  for (const key of KEYS) {
    it(`does not mutate the params it is given (key "${key}", full query)`, () => {
      const params = new URLSearchParams(`path=p&path=q&${key}=v&${key}=w&token=t`);
      const before = snapshot(params);
      const beforeString = params.toString();

      parseDetailQuery(params, key);

      expect(snapshot(params)).toEqual(before);
      expect(params.toString()).toBe(beforeString);
    });

    it(`does not mutate the params on the undefined path (key "${key}")`, () => {
      const params = new URLSearchParams("token=t&watch=true");
      const before = snapshot(params);

      expect(parseDetailQuery(params, key)).toBeUndefined();
      expect(snapshot(params)).toEqual(before);
    });

    it(`does not delete or normalise empty parameters (key "${key}")`, () => {
      const params = new URLSearchParams(`path=&${key}=`);
      const before = snapshot(params);

      parseDetailQuery(params, key);

      expect(snapshot(params)).toEqual(before);
      expect(params.has("path")).toBe(true);
      expect(params.has(key)).toBe(true);
    });

    it(`is idempotent: repeated calls give equal results (key "${key}")`, () => {
      const params = new URLSearchParams(`path=p&path=q&${key}=v&${key}=w`);

      const first = parseDetailQuery(params, key);
      const second = parseDetailQuery(params, key);
      const third = parseDetailQuery(params, key);

      expect(second).toEqual(first);
      expect(third).toEqual(first);
      expect(first).toEqual({ path: "p", value: "v" });
    });

    it("asking for one key does not disturb the answer for the other", () => {
      const other: Key = key === "run" ? "hash" : "run";
      const params = new URLSearchParams("path=p&run=r&hash=h");

      const before = parseDetailQuery(params, other);
      parseDetailQuery(params, key);
      const after = parseDetailQuery(params, other);

      expect(after).toEqual(before);
    });

    it(`returns a fresh object each call, not a shared mutable one (key "${key}")`, () => {
      const params = new URLSearchParams(`path=p&${key}=v`);

      const first = parseDetailQuery(params, key);
      expect(first).toBeDefined();
      (first as { path: string }).path = "tampered";

      expect(parseDetailQuery(params, key)).toEqual({ path: "p", value: "v" });
    });
  }
});
