/**
 * Adversarial tests for `servicePath` / `renderSystemdUnit`.
 *
 * Oracle: the TJ-1563 spec ("a generated service unit carries a usable PATH")
 * only. The implementation was not read. Every assertion below traces to a
 * sentence in that spec; where the spec is silent, nothing is asserted.
 */
import { posix as posixPath } from "node:path";
import { describe, expect, it } from "vitest";
import { renderSystemdUnit, servicePath } from "../../src/service/unit.js";

/** Spec: "When nothing survives ... it is `/usr/local/bin:/usr/bin:/bin`." */
const FALLBACK = "/usr/local/bin:/usr/bin:/bin";

/** Characters the spec says cause an entry to be dropped, not escaped. */
const UNSAFE = ['"', "\\", "\n", "\r"] as const;

const baseSpec = {
  repo: "github.com/acme/widgets",
  name: "code-local",
  path: "/home/op/repos/widget",
  exec: "/home/op/.nvm/versions/node/v22.3.0/bin/ghostrail",
  interval: "5m",
  stopTimeoutSec: 900,
  searchPath: "/usr/local/bin:/usr/bin:/bin",
};

function makeSpec(overrides: Partial<typeof baseSpec> = {}) {
  return { ...baseSpec, ...overrides };
}

function lines(unit: string): string[] {
  return unit.split("\n");
}

/** Every line that declares the service PATH, in the form the spec dictates. */
function pathDirectives(unit: string): string[] {
  return lines(unit).filter((line) => line.trimStart().startsWith("Environment=PATH="));
}

/** Any line that touches PATH at all, however it is spelled. */
function pathishLines(unit: string): string[] {
  return lines(unit).filter((line) => line.includes("PATH"));
}

/** The quoted value of the single `Environment=PATH="..."` directive. */
function renderedPath(unit: string): string {
  const found = pathDirectives(unit);
  expect(found, `expected exactly one Environment=PATH= directive in:\n${unit}`).toHaveLength(1);
  const directive = found[0] ?? "";
  const match = /^Environment=PATH="(.*)"$/.exec(directive);
  expect(
    match,
    `spec requires Environment=PATH="<value>" (quoted); got: ${JSON.stringify(directive)}`,
  ).not.toBeNull();
  return match?.[1] ?? "";
}

/** The body of an ini-style `[Name]` section, exclusive of following sections. */
function section(unit: string, name: string): string[] {
  const all = lines(unit);
  const start = all.findIndex((line) => line.trim() === `[${name}]`);
  expect(start, `expected a [${name}] section in:\n${unit}`).toBeGreaterThanOrEqual(0);
  const rest = all.slice(start + 1);
  const end = rest.findIndex((line) => /^\s*\[.+\]\s*$/.test(line));
  return end === -1 ? rest : rest.slice(0, end);
}

function entries(result: string): string[] {
  return result.split(":");
}

describe("servicePath: shape of the result", () => {
  it("returns a colon-separated list with no empty entries", () => {
    const result = servicePath("/a/bin::/b/bin:", "/opt/gr/bin/ghostrail");
    expect(entries(result).every((entry) => entry.length > 0)).toBe(true);
    expect(result.startsWith(":")).toBe(false);
    expect(result.endsWith(":")).toBe(false);
    expect(result).not.toContain("::");
  });

  it("preserves the order of the inherited entries", () => {
    const inherited = "/first/bin:/second/bin:/third/bin";
    const result = servicePath(inherited, "/first/bin/ghostrail");
    const kept = entries(result).filter((entry) => inherited.split(":").includes(entry));
    expect(kept).toEqual(["/first/bin", "/second/bin", "/third/bin"]);
  });

  it("never returns an empty string, whatever it is handed", () => {
    const cases: Array<[string | undefined, string]> = [
      [undefined, ""],
      ["", ""],
      [":::", "ghostrail"],
      ["relative/bin", "ghostrail"],
      ["", "/opt/gr/bin/ghostrail"],
      ["/usr/bin", "ghostrail"],
    ];
    for (const [inherited, exec] of cases) {
      const result = servicePath(inherited, exec);
      expect(result, `empty result for ${JSON.stringify([inherited, exec])}`).not.toBe("");
    }
  });

  it("never invents an entry: everything comes from the inherited PATH, the exec dir, or the fallback", () => {
    const inherited = "/home/op/.local/bin:/usr/bin:/bin";
    const exec = "/home/op/.nvm/versions/node/v22.3.0/bin/ghostrail";
    const allowed = new Set([...inherited.split(":"), posixPath.dirname(exec)]);
    for (const entry of entries(servicePath(inherited, exec))) {
      expect(allowed.has(entry), `unexpected entry ${entry}`).toBe(true);
    }
  });
});

describe("servicePath: the exec directory comes first", () => {
  it("prepends the directory of an absolute exec that is not already listed", () => {
    const result = servicePath(
      "/usr/bin:/bin",
      "/home/op/.nvm/versions/node/v22.3.0/bin/ghostrail",
    );
    expect(result).toBe("/home/op/.nvm/versions/node/v22.3.0/bin:/usr/bin:/bin");
  });

  it("is the only entry when nothing is inherited but exec is absolute", () => {
    expect(servicePath(undefined, "/opt/ghostrail/bin/ghostrail")).toBe("/opt/ghostrail/bin");
    expect(servicePath("", "/opt/ghostrail/bin/ghostrail")).toBe("/opt/ghostrail/bin");
  });

  it("handles a binary sitting directly in the root directory", () => {
    expect(servicePath("/usr/bin", "/ghostrail")).toBe("/:/usr/bin");
  });

  it("does not duplicate the exec directory when it is already listed", () => {
    const result = servicePath("/opt/gr/bin:/usr/bin:/bin", "/opt/gr/bin/ghostrail");
    expect(result).toBe("/opt/gr/bin:/usr/bin:/bin");
    expect(entries(result).filter((entry) => entry === "/opt/gr/bin")).toHaveLength(1);
  });

  it("leaves an already-listed exec directory where it is instead of hoisting it", () => {
    const inherited = "/usr/bin:/bin:/opt/gr/bin";
    expect(servicePath(inherited, "/opt/gr/bin/ghostrail")).toBe(inherited);
  });

  it("does not prepend anything for a relative exec", () => {
    expect(servicePath("/usr/bin:/bin", "ghostrail")).toBe("/usr/bin:/bin");
    expect(servicePath("/usr/bin:/bin", "./bin/ghostrail")).toBe("/usr/bin:/bin");
    expect(servicePath("/usr/bin:/bin", "../gr/bin/ghostrail")).toBe("/usr/bin:/bin");
    expect(servicePath("/usr/bin:/bin", "bin/ghostrail")).toBe("/usr/bin:/bin");
  });

  it("does not prepend anything for an empty exec", () => {
    expect(servicePath("/usr/bin:/bin", "")).toBe("/usr/bin:/bin");
  });

  it("falls back when the exec is relative and nothing inherited survives", () => {
    expect(servicePath(undefined, "ghostrail")).toBe(FALLBACK);
    expect(servicePath("", "./ghostrail")).toBe(FALLBACK);
  });
});

describe("servicePath: dropped entries", () => {
  it("drops relative entries", () => {
    const result = servicePath(
      "/usr/bin:relative/bin:./here:../there:bin:/bin",
      "/opt/gr/bin/ghostrail",
    );
    expect(result).toBe("/opt/gr/bin:/usr/bin:/bin");
  });

  it("drops empty entries wherever they appear", () => {
    expect(servicePath(":/usr/bin::/bin:", "/opt/gr/bin/ghostrail")).toBe(
      "/opt/gr/bin:/usr/bin:/bin",
    );
  });

  it('never treats the working directory as searchable: no "." and no empty segment survive', () => {
    const result = servicePath(".:/usr/bin::/bin:.", "/opt/gr/bin/ghostrail");
    expect(entries(result)).not.toContain(".");
    expect(entries(result)).not.toContain("");
    expect(entries(result).every((entry) => entry.startsWith("/"))).toBe(true);
  });

  it.each([
    ["double quote", '/opt/we"ird/bin'],
    ["backslash", "/opt/we\\ird/bin"],
    ["newline", "/opt/we\nird/bin"],
    ["carriage return", "/opt/we\rird/bin"],
  ])("drops an entry containing a %s", (_label, bad) => {
    const result = servicePath(`/usr/bin:${bad}:/bin`, "/opt/gr/bin/ghostrail");
    expect(result).toBe("/opt/gr/bin:/usr/bin:/bin");
  });

  it("drops rather than escapes: the result never carries an unsafe character", () => {
    const inherited = [
      "/usr/bin",
      '/opt/a"b/bin',
      "/opt/a\\b/bin",
      "/opt/a\nb/bin",
      "/opt/a\rb/bin",
      "/bin",
    ].join(":");
    const result = servicePath(inherited, "/opt/gr/bin/ghostrail");
    for (const ch of UNSAFE) {
      expect(result.includes(ch), `result still contains ${JSON.stringify(ch)}`).toBe(false);
    }
  });

  it("keeps an entry containing a space: a space is not an unsafe character", () => {
    const result = servicePath("/opt/my tools/bin:/usr/bin", "/opt/gr/bin/ghostrail");
    expect(entries(result)).toContain("/opt/my tools/bin");
  });

  it("keeps an entry containing a percent sign: escaping that is the renderer\u2019s job", () => {
    const result = servicePath("/opt/%h/bin:/usr/bin", "/opt/gr/bin/ghostrail");
    expect(entries(result)).toContain("/opt/%h/bin");
  });

  it("does not let an unsafe exec directory through the front door", () => {
    const result = servicePath("/usr/bin:/bin", '/opt/we"ird/bin/ghostrail');
    for (const ch of UNSAFE) {
      expect(result.includes(ch), `result still contains ${JSON.stringify(ch)}`).toBe(false);
    }
  });

  it("falls back when every inherited entry is dropped and exec is relative", () => {
    expect(servicePath("relative:.:\u0020:", "ghostrail")).not.toBe("");
    expect(servicePath("rel/bin:./x:../y", "ghostrail")).toBe(FALLBACK);
    expect(servicePath('/a"b:/c\\d:/e\nf', "ghostrail")).toBe(FALLBACK);
    expect(servicePath("::::", "ghostrail")).toBe(FALLBACK);
  });
});

describe("servicePath: duplicates", () => {
  it("drops duplicates, keeping the first occurrence", () => {
    expect(servicePath("/a/bin:/b/bin:/a/bin:/c/bin:/b/bin", "ghostrail")).toBe(
      "/a/bin:/b/bin:/c/bin",
    );
  });

  it("keeps the first occurrence even when the duplicate is the exec directory", () => {
    const result = servicePath("/usr/bin:/opt/gr/bin:/bin:/opt/gr/bin", "/opt/gr/bin/ghostrail");
    expect(result).toBe("/usr/bin:/opt/gr/bin:/bin");
  });

  it("returns each entry at most once", () => {
    const result = servicePath("/a:/b:/a:/b:/c:/a", "/a/ghostrail");
    expect(new Set(entries(result)).size).toBe(entries(result).length);
  });

  it("is idempotent: feeding the result back in changes nothing", () => {
    const exec = "/opt/gr/bin/ghostrail";
    const first = servicePath('/usr/bin::rel:/opt/gr/bin:/usr/bin:/b"ad', exec);
    expect(servicePath(first, exec)).toBe(first);
  });
});

describe("renderSystemdUnit: the PATH directive", () => {
  it("writes Environment=PATH= exactly once", () => {
    const unit = renderSystemdUnit(makeSpec());
    expect(pathDirectives(unit)).toHaveLength(1);
    expect(pathishLines(unit).filter((line) => line.includes("Environment="))).toHaveLength(1);
  });

  it("writes the directive in the [Service] section", () => {
    const unit = renderSystemdUnit(makeSpec());
    const body = section(unit, "Service");
    expect(body.some((line) => line.trimStart().startsWith("Environment=PATH="))).toBe(true);
  });

  it("quotes the value", () => {
    const unit = renderSystemdUnit(makeSpec({ searchPath: "/opt/my tools/bin:/usr/bin" }));
    expect(pathDirectives(unit)[0]).toBe('Environment=PATH="/opt/my tools/bin:/usr/bin"');
  });

  it("keeps a value with a space on one directive rather than splitting it into two assignments", () => {
    const unit = renderSystemdUnit(makeSpec({ searchPath: "/opt/my tools/bin:/usr/bin" }));
    expect(renderedPath(unit)).toBe("/opt/my tools/bin:/usr/bin");
    expect(pathishLines(unit)).toHaveLength(1);
  });

  it("passes the search path through verbatim apart from percent doubling", () => {
    const searchPath = "/home/op/.nvm/versions/node/v22.3.0/bin:/home/op/.local/bin:/usr/bin:/bin";
    const unit = renderSystemdUnit(makeSpec({ searchPath }));
    expect(renderedPath(unit)).toBe(searchPath);
  });

  it("doubles a percent so systemd does not expand a specifier", () => {
    const unit = renderSystemdUnit(makeSpec({ searchPath: "/opt/%h/bin:/usr/bin" }));
    expect(renderedPath(unit)).toBe("/opt/%%h/bin:/usr/bin");
  });

  it("doubles every percent, including one that is already doubled", () => {
    const unit = renderSystemdUnit(makeSpec({ searchPath: "/a/%%i/b:/c/%n/d:/100%/e" }));
    expect(renderedPath(unit)).toBe("/a/%%%%i/b:/c/%%n/d:/100%%/e");
  });

  it("leaves no lone percent in the rendered value", () => {
    const unit = renderSystemdUnit(makeSpec({ searchPath: "/opt/%h/bin:/pct%/x:/usr/bin" }));
    const value = renderedPath(unit);
    expect(/(^|[^%])%(%%)*($|[^%])/.test(value), `lone % in ${value}`).toBe(false);
  });

  it("still writes the directive when the search path is empty", () => {
    const unit = renderSystemdUnit(makeSpec({ searchPath: "" }));
    expect(pathDirectives(unit)).toHaveLength(1);
    expect(renderedPath(unit)).toBe("");
  });
});

describe("renderSystemdUnit: everything else about the unit", () => {
  it("keeps the description, working directory, exec, restart policy and stop timeout", () => {
    const spec = makeSpec();
    const unit = renderSystemdUnit(spec);
    expect(unit).toContain(spec.name);
    expect(unit).toMatch(new RegExp(`^\\s*WorkingDirectory=${spec.path}\\s*$`, "m"));
    expect(unit).toMatch(/^\s*ExecStart=/m);
    expect(unit).toMatch(/^\s*Restart=/m);
    expect(unit).toMatch(new RegExp(`^\\s*TimeoutStopSec=${spec.stopTimeoutSec}\\s*$`, "m"));
  });

  it("writes ExecStart with the absolute binary quoted", () => {
    const spec = makeSpec();
    const execLine = lines(renderSystemdUnit(spec)).find((line) =>
      line.trimStart().startsWith("ExecStart="),
    );
    expect(execLine).toBeDefined();
    expect(execLine).toContain(`"${spec.exec}"`);
  });

  it("mentions the poll interval", () => {
    expect(renderSystemdUnit(makeSpec({ interval: "11m" }))).toContain("11m");
  });

  it("is deterministic: the same spec renders byte-for-byte the same unit", () => {
    const spec = makeSpec();
    expect(renderSystemdUnit(spec)).toBe(renderSystemdUnit({ ...spec }));
  });

  it("changing only the search path changes only the PATH line", () => {
    const a = renderSystemdUnit(makeSpec({ searchPath: "/usr/bin:/bin" }));
    const b = renderSystemdUnit(makeSpec({ searchPath: "/opt/gr/bin:/usr/bin:/bin" }));
    const strip = (unit: string) =>
      lines(unit).filter((line) => !line.trimStart().startsWith("Environment=PATH="));
    expect(strip(a)).toEqual(strip(b));
    expect(a).not.toBe(b);
  });

  it("renders the sections in a stable order with the PATH directive after [Service]", () => {
    const unit = renderSystemdUnit(makeSpec());
    const all = lines(unit);
    const serviceAt = all.findIndex((line) => line.trim() === "[Service]");
    const pathAt = all.findIndex((line) => line.trimStart().startsWith("Environment=PATH="));
    expect(serviceAt).toBeGreaterThanOrEqual(0);
    expect(pathAt).toBeGreaterThan(serviceAt);
  });
});

describe("servicePath feeding renderSystemdUnit", () => {
  it("produces a unit whose PATH directive cannot break its own quoting", () => {
    const inherited = '/home/op/.local/bin:/opt/a"b:/opt/c\\d:/opt/e\nf:/usr/bin:/bin';
    const exec = "/home/op/.nvm/versions/node/v22.3.0/bin/ghostrail";
    const unit = renderSystemdUnit(makeSpec({ exec, searchPath: servicePath(inherited, exec) }));
    const directive = pathDirectives(unit);
    expect(directive).toHaveLength(1);
    expect(directive[0]).toBe(
      'Environment=PATH="/home/op/.nvm/versions/node/v22.3.0/bin:/home/op/.local/bin:/usr/bin:/bin"',
    );
  });

  it("carries the directory of the running binary into the unit", () => {
    const exec = "/home/op/.nvm/versions/node/v22.3.0/bin/ghostrail";
    const unit = renderSystemdUnit(
      makeSpec({ exec, searchPath: servicePath("/usr/bin:/bin", exec) }),
    );
    expect(entries(renderedPath(unit))[0]).toBe(posixPath.dirname(exec));
  });

  it("never renders an empty PATH, even from a stripped environment", () => {
    const unit = renderSystemdUnit(
      makeSpec({ exec: "ghostrail", searchPath: servicePath(undefined, "ghostrail") }),
    );
    expect(renderedPath(unit)).toBe(FALLBACK);
  });
});
