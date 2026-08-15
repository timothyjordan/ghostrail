import { describe, expect, it } from "vitest";

import { KNOWN_SECRETS, mentionedKeys } from "../../src/secrets/setup.js";

/**
 * Oracle: the `mentionedKeys` section of the secrets-setup spec (TJ-1504).
 *
 * Stated contract:
 *  - live assignment counts (`GH_TOKEN=x`)
 *  - commented placeholder counts (`# GH_TOKEN=`, `#GH_TOKEN=`, `#   export GH_TOKEN=`)
 *  - live `export GH_TOKEN=x` counts
 *  - whitespace around the line and around the key is ignored
 *  - a line with no `=` is not a mention (prose naming a variable is not a mention)
 *  - a line whose key is empty is not a mention
 *  - the value is never inspected or returned
 *  - empty content yields an empty set
 */

describe("mentionedKeys", () => {
  describe("what counts as a mention", () => {
    it("returns the key of a plain live assignment", () => {
      expect(mentionedKeys("GH_TOKEN=ghp_x")).toEqual(new Set(["GH_TOKEN"]));
    });

    it("returns the key of a live `export` assignment", () => {
      expect(mentionedKeys("export GH_TOKEN=ghp_x")).toEqual(new Set(["GH_TOKEN"]));
    });

    it("returns the key of a commented placeholder written as `# KEY=`", () => {
      expect(mentionedKeys("# GH_TOKEN=")).toEqual(new Set(["GH_TOKEN"]));
    });

    it("returns the key of a commented placeholder written without a space after `#`", () => {
      expect(mentionedKeys("#GH_TOKEN=")).toEqual(new Set(["GH_TOKEN"]));
    });

    it("returns the key of a commented `export` placeholder with padded indentation", () => {
      expect(mentionedKeys("#   export GH_TOKEN=")).toEqual(new Set(["GH_TOKEN"]));
    });

    it("counts a live assignment whose value is empty", () => {
      expect(mentionedKeys("GH_TOKEN=")).toEqual(new Set(["GH_TOKEN"]));
    });

    it("counts every distinct key across a multi-line file, live and commented alike", () => {
      const content = [
        "# ghostrail secrets",
        "GH_TOKEN=ghp_live",
        "# ANTHROPIC_API_KEY=",
        "#export LINEAR_API_KEY=",
        "   export SLACK_TOKEN=xoxb-live   ",
      ].join("\n");

      expect(mentionedKeys(content)).toEqual(
        new Set(["GH_TOKEN", "ANTHROPIC_API_KEY", "LINEAR_API_KEY", "SLACK_TOKEN"]),
      );
    });

    it("collapses a key mentioned several times, live and commented, into one entry", () => {
      const content = [
        "# GH_TOKEN=",
        "GH_TOKEN=ghp_one",
        "export GH_TOKEN=ghp_two",
        "   GH_TOKEN   =ghp_three",
      ].join("\n");

      const result = mentionedKeys(content);
      expect(result.has("GH_TOKEN")).toBe(true);
      expect(result.size).toBe(1);
    });
  });

  describe("whitespace handling", () => {
    it("ignores leading and trailing whitespace around the whole line", () => {
      expect(mentionedKeys("\t   GH_TOKEN=ghp_x   \t")).toEqual(new Set(["GH_TOKEN"]));
    });

    it("ignores whitespace between the key and the `=`", () => {
      expect(mentionedKeys("GH_TOKEN   =ghp_x")).toEqual(new Set(["GH_TOKEN"]));
    });

    it("ignores whitespace on both sides of the key in a commented placeholder", () => {
      expect(mentionedKeys("#    GH_TOKEN   =   ")).toEqual(new Set(["GH_TOKEN"]));
    });

    it("ignores a trailing carriage return on a CRLF line", () => {
      expect(mentionedKeys("# GH_TOKEN=\r\nANTHROPIC_API_KEY=sk-live\r\n")).toEqual(
        new Set(["GH_TOKEN", "ANTHROPIC_API_KEY"]),
      );
    });
  });

  describe("the `=` is what separates a placeholder from prose", () => {
    it("does not count a prose comment that merely names a variable", () => {
      expect(mentionedKeys("# set GH_TOKEN before running")).toEqual(new Set());
    });

    it("does not count a bare key on a live line with no `=`", () => {
      expect(mentionedKeys("GH_TOKEN")).toEqual(new Set());
    });

    it("does not count a bare commented key with no `=`", () => {
      expect(mentionedKeys("# GH_TOKEN")).toEqual(new Set());
    });

    it("does not count `export KEY` with no `=`", () => {
      expect(mentionedKeys("export GH_TOKEN")).toEqual(new Set());
    });

    it("counts only the lines that carry an `=` when prose and placeholders are mixed", () => {
      const content = [
        "# You must set GH_TOKEN and ANTHROPIC_API_KEY before running.",
        "# LINEAR_API_KEY=",
      ].join("\n");

      expect(mentionedKeys(content)).toEqual(new Set(["LINEAR_API_KEY"]));
    });
  });

  describe("empty keys", () => {
    it("does not count a line that is only `=`", () => {
      const result = mentionedKeys("=");
      expect(result.has("")).toBe(false);
      expect(result.size).toBe(0);
    });

    it("does not count a line whose key is only whitespace", () => {
      const result = mentionedKeys("    =some_value");
      expect(result.has("")).toBe(false);
      expect(result.size).toBe(0);
    });

    it("does not count a commented line whose key is empty", () => {
      const result = mentionedKeys("#  =some_value");
      expect(result.has("")).toBe(false);
      expect(result.size).toBe(0);
    });

    it("never adds an empty string to the set even alongside real mentions", () => {
      const result = mentionedKeys("=orphan\nGH_TOKEN=ghp_x\n  =another\n");
      expect(result).toEqual(new Set(["GH_TOKEN"]));
    });
  });

  describe("the value is never inspected or returned", () => {
    it("does not return a value that itself looks like a variable name", () => {
      const result = mentionedKeys("GH_TOKEN=ANTHROPIC_API_KEY");
      expect(result).toEqual(new Set(["GH_TOKEN"]));
    });

    it("returns only the key when the value itself contains `=`", () => {
      expect(mentionedKeys("GH_TOKEN=a=b=c")).toEqual(new Set(["GH_TOKEN"]));
    });

    it("returns only the key when the value contains a full second assignment", () => {
      const result = mentionedKeys("GH_TOKEN=OTHER_KEY=leaked_value");
      expect(result.has("GH_TOKEN")).toBe(true);
      expect(result.has("OTHER_KEY")).toBe(false);
      expect(result.has("leaked_value")).toBe(false);
    });

    it("surfaces no secret material anywhere in the returned set", () => {
      const secretValues = ["ghp_supersecret", "sk-ant-supersecret", "xoxb-supersecret"];
      const content = [
        "GH_TOKEN=ghp_supersecret",
        "export ANTHROPIC_API_KEY=sk-ant-supersecret",
        "#   SLACK_TOKEN=xoxb-supersecret",
      ].join("\n");

      const result = mentionedKeys(content);
      for (const entry of result) {
        for (const value of secretValues) {
          expect(entry).not.toContain(value);
        }
      }
      expect(result).toEqual(new Set(["GH_TOKEN", "ANTHROPIC_API_KEY", "SLACK_TOKEN"]));
    });

    it("does not treat a quoted value as a source of additional keys", () => {
      const result = mentionedKeys('GH_TOKEN="A_KEY=1 B_KEY=2"');
      expect(result.has("GH_TOKEN")).toBe(true);
      expect(result.has("A_KEY")).toBe(false);
      expect(result.has("B_KEY")).toBe(false);
    });
  });

  describe("empty and blank content", () => {
    it("returns an empty set for empty content", () => {
      expect(mentionedKeys("")).toEqual(new Set());
    });

    it("returns a Set instance for empty content", () => {
      expect(mentionedKeys("")).toBeInstanceOf(Set);
    });

    it("returns an empty set for content that is only newlines and spaces", () => {
      expect(mentionedKeys("\n\n   \n\t\n")).toEqual(new Set());
    });

    it("returns an empty set for a file of comments that carry no `=`", () => {
      const content = [
        "# ghostrail secrets file",
        "#",
        "# Values here override the ambient environment.",
      ].join("\n");

      expect(mentionedKeys(content)).toEqual(new Set());
    });
  });

  describe("`export` must be a separate word, not a prefix", () => {
    it("does not strip a bare `export` prefix that is glued to the key", () => {
      // `exportGH_TOKEN=x` names a variable called `exportGH_TOKEN`, not `GH_TOKEN`.
      expect(mentionedKeys("exportGH_TOKEN=ghp_x").has("GH_TOKEN")).toBe(false);
    });

    it("does not strip an `export` prefix glued to the key in a commented line", () => {
      expect(mentionedKeys("#exportGH_TOKEN=").has("GH_TOKEN")).toBe(false);
    });
  });

  describe("idempotence of the call itself", () => {
    it("returns the same key set when called twice on the same content", () => {
      const content = "# GH_TOKEN=\nexport ANTHROPIC_API_KEY=sk-live\n";
      expect(mentionedKeys(content)).toEqual(mentionedKeys(content));
    });

    it("returns a fresh set, so mutating one result does not affect the next call", () => {
      const content = "GH_TOKEN=ghp_x";
      const first = mentionedKeys(content);
      first.clear();
      expect(mentionedKeys(content)).toEqual(new Set(["GH_TOKEN"]));
    });
  });

  describe("interaction with KNOWN_SECRETS", () => {
    it("mentions every known secret when the file carries a commented placeholder for each", () => {
      const content = KNOWN_SECRETS.map((spec) => `# ${spec.key}=`).join("\n");
      const result = mentionedKeys(content);

      for (const spec of KNOWN_SECRETS) {
        expect(result.has(spec.key)).toBe(true);
      }
    });

    it("mentions every known secret when the file carries a live assignment for each, without returning any value", () => {
      const content = KNOWN_SECRETS.map((spec) => `export ${spec.key}=value_for_${spec.key}`).join(
        "\n",
      );
      const result = mentionedKeys(content);

      for (const spec of KNOWN_SECRETS) {
        expect(result.has(spec.key)).toBe(true);
        expect(result.has(`value_for_${spec.key}`)).toBe(false);
      }
    });

    it("mentions no known secret when the file only names them in prose", () => {
      const content = KNOWN_SECRETS.map(
        (spec) => `# Remember to set ${spec.key} before running ghostrail`,
      ).join("\n");
      const result = mentionedKeys(content);

      for (const spec of KNOWN_SECRETS) {
        expect(result.has(spec.key)).toBe(false);
      }
    });

    it("reports a key ghostrail does not read as a mention of itself and never as its value", () => {
      const content = "SOME_UNRELATED_KEY=unrelated_value";
      const result = mentionedKeys(content);

      expect(result).toEqual(new Set(["SOME_UNRELATED_KEY"]));
    });
  });
});
