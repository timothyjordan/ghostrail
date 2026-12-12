import { describe, expect, it } from "vitest";

import { dockerBuildArgs } from "../../src/image/build.js";

/**
 * Oracle: the spec section "`dockerBuildArgs`" only.
 *
 *   Default (when `options?.cached` is not `true`):
 *     `["build", "--pull", "--no-cache", "-f", dockerfile, "-t", tag, context]`
 *   When `options?.cached === true`:
 *     `["build", "-f", dockerfile, "-t", tag, context]`
 *   "Every value is passed as its own array element, never concatenated or
 *    shell quoted. A path containing a space must survive as a single element."
 *   "Pure: no I/O, and the same inputs always produce the same array."
 *   "The returned array is fresh on every call, so a caller mutating one result
 *    cannot affect another."
 *
 * Signature per the public surface: dockerBuildArgs(dockerfile, context, tag, options?).
 * Note the argument order (context second) differs from the output order (tag
 * before context), which is exactly the kind of thing an implementation gets
 * wrong, so every case below pins both.
 */

describe("dockerBuildArgs: exact shape and order", () => {
  it("returns [build, --pull, --no-cache, -f, dockerfile, -t, tag, context] by default", () => {
    expect(
      dockerBuildArgs("docker/factory.Dockerfile", "docker", "ghostrail-factory:local"),
    ).toEqual([
      "build",
      "--pull",
      "--no-cache",
      "-f",
      "docker/factory.Dockerfile",
      "-t",
      "ghostrail-factory:local",
      "docker",
    ]);
  });

  it("omits --pull and --no-cache when options.cached is true", () => {
    expect(
      dockerBuildArgs("docker/factory.Dockerfile", "docker", "ghostrail-factory:local", {
        cached: true,
      }),
    ).toEqual([
      "build",
      "-f",
      "docker/factory.Dockerfile",
      "-t",
      "ghostrail-factory:local",
      "docker",
    ]);
  });

  it("keeps --pull and --no-cache when options.cached is false", () => {
    expect(
      dockerBuildArgs("docker/factory.Dockerfile", "docker", "ghostrail-factory:local", {
        cached: false,
      }),
    ).toEqual([
      "build",
      "--pull",
      "--no-cache",
      "-f",
      "docker/factory.Dockerfile",
      "-t",
      "ghostrail-factory:local",
      "docker",
    ]);
  });

  it("places the tag before the context, not in argument order", () => {
    // Arguments are (dockerfile, context, tag); output must be ... -t tag, context.
    const args = dockerBuildArgs("DF", "CTX", "TAG");

    expect(args[6]).toBe("TAG");
    expect(args[7]).toBe("CTX");
    expect(args.at(-1)).toBe("CTX");
  });

  it("uses --pull, --no-cache, -f for the Dockerfile and -t for the tag", () => {
    const args = dockerBuildArgs("DF", "CTX", "TAG");

    expect(args[1]).toBe("--pull");
    expect(args[2]).toBe("--no-cache");
    expect(args[3]).toBe("-f");
    expect(args[4]).toBe("DF");
    expect(args[5]).toBe("-t");
  });

  it("starts with the build subcommand and omits the docker executable", () => {
    const args = dockerBuildArgs("DF", "CTX", "TAG");

    expect(args[0]).toBe("build");
    expect(args).not.toContain("docker");
  });

  it("returns eight elements by default and six when cached", () => {
    expect(dockerBuildArgs("DF", "CTX", "TAG")).toHaveLength(8);
    expect(dockerBuildArgs("DF", "CTX", "TAG", { cached: true })).toHaveLength(6);
  });

  it("returns a real array of strings", () => {
    const args = dockerBuildArgs("DF", "CTX", "TAG");

    expect(Array.isArray(args)).toBe(true);
    for (const element of args) {
      expect(typeof element).toBe("string");
    }
  });

  it("never emits a combined flag-and-value element", () => {
    const args = dockerBuildArgs("DF", "CTX", "TAG");

    expect(args).not.toContain("-fDF");
    expect(args).not.toContain("-tTAG");
    expect(args).not.toContain("-f=DF");
    expect(args).not.toContain("-t=TAG");
    expect(args).not.toContain("--file");
    expect(args).not.toContain("--tag");
  });
});

describe("dockerBuildArgs: paths with spaces survive unquoted", () => {
  it("keeps a Dockerfile path with spaces as one unquoted element", () => {
    const dockerfile = "/Users/tj/My Projects/ghost rail/docker/factory.Dockerfile";
    const args = dockerBuildArgs(dockerfile, "ctx", "tag");

    expect(args[4]).toBe(dockerfile);
    expect(args).toHaveLength(8);
  });

  it("keeps a context path with spaces as one unquoted element", () => {
    const context = "/Users/tj/My Projects/ghost rail/docker";
    const args = dockerBuildArgs("df", context, "tag");

    expect(args[7]).toBe(context);
    expect(args).toHaveLength(8);
  });

  it("keeps a tag containing a space as one unquoted element", () => {
    const tag = "ghostrail factory:local";
    const args = dockerBuildArgs("df", "ctx", tag);

    expect(args[6]).toBe(tag);
    expect(args).toHaveLength(8);
  });

  it("does not wrap spaced values in single or double quotes", () => {
    const dockerfile = "a b/Dockerfile";
    const context = "a b";
    const tag = "t g";
    const args = dockerBuildArgs(dockerfile, context, tag);

    expect(args[4]).toBe(dockerfile);
    expect(args[6]).toBe(tag);
    expect(args[7]).toBe(context);
    expect(args[4]).not.toBe(`"${dockerfile}"`);
    expect(args[4]).not.toBe(`'${dockerfile}'`);
    expect(args[7]).not.toBe(`"${context}"`);
    expect(args[7]).not.toBe(`'${context}'`);
  });

  it("does not backslash-escape spaces the way a shell would", () => {
    const args = dockerBuildArgs("a b/Dockerfile", "a b", "t g");

    for (const element of args) {
      expect(element).not.toContain("\\ ");
    }
  });

  it("does not split a spaced path into multiple elements", () => {
    const args = dockerBuildArgs("one two three/Dockerfile", "one two three", "tag");

    expect(args).not.toContain("one");
    expect(args).not.toContain("two");
    expect(args).not.toContain("three");
    expect(args).toHaveLength(8);
  });

  it("preserves leading and trailing whitespace in every value", () => {
    const dockerfile = "  padded/Dockerfile  ";
    const context = "\tpadded ctx\t";
    const tag = " padded:tag ";
    const args = dockerBuildArgs(dockerfile, context, tag);

    expect(args[4]).toBe(dockerfile);
    expect(args[6]).toBe(tag);
    expect(args[7]).toBe(context);
  });
});

describe("dockerBuildArgs: values that look like flags stay positional", () => {
  it("passes a tag literally named -f in the tag position", () => {
    const args = dockerBuildArgs("df", "ctx", "-f");

    expect(args).toEqual(["build", "--pull", "--no-cache", "-f", "df", "-t", "-f", "ctx"]);
  });

  it("passes a tag literally named -t without collapsing the real -t flag", () => {
    const args = dockerBuildArgs("df", "ctx", "-t");

    expect(args).toEqual(["build", "--pull", "--no-cache", "-f", "df", "-t", "-t", "ctx"]);
    expect(args).toHaveLength(8);
  });

  it("passes a Dockerfile path starting with -- positionally", () => {
    const args = dockerBuildArgs("--not-a-flag/Dockerfile", "ctx", "tag");

    expect(args).toEqual([
      "build",
      "--pull",
      "--no-cache",
      "-f",
      "--not-a-flag/Dockerfile",
      "-t",
      "tag",
      "ctx",
    ]);
  });

  it("passes a context starting with -- positionally and still last", () => {
    const args = dockerBuildArgs("df", "--weird-context", "tag");

    expect(args).toEqual([
      "build",
      "--pull",
      "--no-cache",
      "-f",
      "df",
      "-t",
      "tag",
      "--weird-context",
    ]);
    expect(args.at(-1)).toBe("--weird-context");
  });

  it("does not reorder when every value looks like a flag", () => {
    const args = dockerBuildArgs("--dockerfile", "--context", "--tag");

    expect(args).toEqual([
      "build",
      "--pull",
      "--no-cache",
      "-f",
      "--dockerfile",
      "-t",
      "--tag",
      "--context",
    ]);
  });

  it("does not insert a -- separator before flag-looking values", () => {
    const args = dockerBuildArgs("--df", "--ctx", "--tag");

    expect(args).not.toContain("--");
    expect(args).toHaveLength(8);
  });

  it("passes a value that is the build subcommand itself without deduping", () => {
    const args = dockerBuildArgs("build", "build", "build");

    expect(args).toEqual(["build", "--pull", "--no-cache", "-f", "build", "-t", "build", "build"]);
  });
});

describe("dockerBuildArgs: empty strings pass through as-is", () => {
  it("keeps an empty dockerfile as an empty element", () => {
    const args = dockerBuildArgs("", "ctx", "tag");

    expect(args).toEqual(["build", "--pull", "--no-cache", "-f", "", "-t", "tag", "ctx"]);
  });

  it("keeps an empty tag as an empty element", () => {
    // The spec's default-on-empty rule belongs to parseImageFlags, not here;
    // dockerBuildArgs says nothing about substituting a default.
    const args = dockerBuildArgs("df", "ctx", "");

    expect(args).toEqual(["build", "--pull", "--no-cache", "-f", "df", "-t", "", "ctx"]);
  });

  it("keeps an empty context as an empty last element", () => {
    const args = dockerBuildArgs("df", "", "tag");

    expect(args).toEqual(["build", "--pull", "--no-cache", "-f", "df", "-t", "tag", ""]);
    expect(args.at(-1)).toBe("");
  });

  it("keeps all three empty without dropping elements", () => {
    const args = dockerBuildArgs("", "", "");

    expect(args).toEqual(["build", "--pull", "--no-cache", "-f", "", "-t", "", ""]);
    expect(args).toHaveLength(8);
  });

  it("does not replace an empty tag with the default factory image", () => {
    const args = dockerBuildArgs("df", "ctx", "");

    expect(args[6]).not.toBe("ghostrail-factory:local");
  });

  it("keeps a whitespace-only value verbatim", () => {
    const args = dockerBuildArgs("   ", "\t", "\n");

    expect(args).toEqual(["build", "--pull", "--no-cache", "-f", "   ", "-t", "\n", "\t"]);
  });
});

describe("dockerBuildArgs: unusual but legal string content", () => {
  it("preserves unicode and emoji in every position", () => {
    const dockerfile = "/项目/образ/Dockerfile.日本語";
    const context = "/项目/образ 🐳";
    const tag = "ghostrail-фабрика:локальный-🚀";
    const args = dockerBuildArgs(dockerfile, context, tag);

    expect(args).toEqual(["build", "--pull", "--no-cache", "-f", dockerfile, "-t", tag, context]);
  });

  it("preserves astral-plane characters without splitting surrogate pairs", () => {
    const dockerfile = "𝕯ockerfile𝖋";
    const args = dockerBuildArgs(dockerfile, "ctx", "tag");

    expect(args[4]).toBe(dockerfile);
    expect(args[4]).toHaveLength(dockerfile.length);
  });

  it("preserves quotes, backslashes and newlines verbatim", () => {
    const dockerfile = 'C:\\Users\\tj\\"quoted"\\Dockerfile';
    const context = "ctx\nwith\r\nnewlines";
    const tag = "tag'with\"quotes`and$dollars";
    const args = dockerBuildArgs(dockerfile, context, tag);

    expect(args).toEqual(["build", "--pull", "--no-cache", "-f", dockerfile, "-t", tag, context]);
  });

  it("does not escape shell metacharacters", () => {
    const context = "ctx; rm -rf / && echo $(whoami) | cat > out";
    const args = dockerBuildArgs("df", context, "tag");

    expect(args[7]).toBe(context);
    expect(args).toHaveLength(8);
  });

  it("preserves a NUL-adjacent control character verbatim", () => {
    const tag = "tag\u0001\u007f";
    const args = dockerBuildArgs("df", "ctx", tag);

    expect(args[6]).toBe(tag);
  });

  it("survives a very long path without truncating it", () => {
    const dockerfile = `${"a".repeat(10_000)}/Dockerfile`;
    const context = "c".repeat(50_000);
    const args = dockerBuildArgs(dockerfile, context, "tag");

    expect(args[4]).toBe(dockerfile);
    expect(args[4]).toHaveLength(10_011);
    expect(args[7]).toBe(context);
    expect(args[7]).toHaveLength(50_000);
    expect(args).toHaveLength(8);
  });

  it("keeps a very long path with embedded spaces as one element", () => {
    const context = `${"dir name ".repeat(2000)}end`;
    const args = dockerBuildArgs("df", context, "tag");

    expect(args[7]).toBe(context);
    expect(args).toHaveLength(8);
  });
});

describe("dockerBuildArgs: purity and freshness", () => {
  it("returns a deeply equal array for the same inputs", () => {
    const first = dockerBuildArgs("df", "ctx", "tag");
    const second = dockerBuildArgs("df", "ctx", "tag");

    expect(second).toEqual(first);
  });

  it("returns a distinct array instance on every call", () => {
    const first = dockerBuildArgs("df", "ctx", "tag");
    const second = dockerBuildArgs("df", "ctx", "tag");

    expect(second).not.toBe(first);
  });

  it("does not let a caller mutating one result affect the next call", () => {
    const first = dockerBuildArgs("df", "ctx", "tag");
    first[0] = "MUTATED";
    first.push("EXTRA");
    first.length = 2;

    const second = dockerBuildArgs("df", "ctx", "tag");

    expect(second).toEqual(["build", "--pull", "--no-cache", "-f", "df", "-t", "tag", "ctx"]);
  });

  it("does not let a caller mutating one result affect an earlier result", () => {
    const first = dockerBuildArgs("df", "ctx", "tag");
    const second = dockerBuildArgs("df", "ctx", "tag");

    second.splice(0, second.length, "wiped");

    expect(first).toEqual(["build", "--pull", "--no-cache", "-f", "df", "-t", "tag", "ctx"]);
  });

  it("returns a mutable (non-frozen, non-sealed) fresh array", () => {
    const args = dockerBuildArgs("df", "ctx", "tag");

    expect(Object.isFrozen(args)).toBe(false);
    expect(Object.isSealed(args)).toBe(false);
  });

  it("stays stable across many interleaved calls with different inputs", () => {
    const a = dockerBuildArgs("df-a", "ctx-a", "tag-a");
    const b = dockerBuildArgs("df-b", "ctx-b", "tag-b");
    const aAgain = dockerBuildArgs("df-a", "ctx-a", "tag-a");

    expect(a).toEqual(["build", "--pull", "--no-cache", "-f", "df-a", "-t", "tag-a", "ctx-a"]);
    expect(b).toEqual(["build", "--pull", "--no-cache", "-f", "df-b", "-t", "tag-b", "ctx-b"]);
    expect(aAgain).toEqual(a);
    expect(aAgain).not.toBe(a);
  });

  it("does not accumulate state across 100 calls", () => {
    for (let index = 0; index < 100; index += 1) {
      const args = dockerBuildArgs(`df${index}`, `ctx${index}`, `tag${index}`);

      expect(args).toEqual([
        "build",
        "--pull",
        "--no-cache",
        "-f",
        `df${index}`,
        "-t",
        `tag${index}`,
        `ctx${index}`,
      ]);
    }
  });
});
