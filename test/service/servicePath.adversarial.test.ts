/**
 * Adversarial tests for `servicePath` (and the `Environment=PATH=` directive
 * `renderSystemdUnit` is specified to write).
 *
 * Every assertion below is derived from the spec text only:
 *
 *   - entries are colon separated and order is preserved
 *   - the directory of `exec` comes first when `exec` is absolute and that
 *     directory is not already in the list
 *   - relative and empty entries are dropped
 *   - entries containing a quote, a backslash, a newline, or a carriage return
 *     are dropped
 *   - duplicates are dropped, keeping the first occurrence
 *   - the result is never empty; the fallback is `/usr/local/bin:/usr/bin:/bin`
 *   - an `undefined` inherited PATH is the no-entries case, not an error
 *   - `renderSystemdUnit` writes `Environment=PATH="<searchPath>"` once, in
 *     `[Service]`, quoted, with `%` doubled to `%%`
 */
import { describe, expect, it } from "vitest";
import { type UnitSpec, renderSystemdUnit, servicePath } from "../../src/service/unit.js";

const FALLBACK = "/usr/local/bin:/usr/bin:/bin";
const FORBIDDEN = ['"', "'", "\\", "\n", "\r"];

function entries(result: string): string[] {
  return result.split(":");
}

function makeSpec(overrides: Partial<UnitSpec> = {}): UnitSpec {
  return {
    repo: "github.com/acme/widgets",
    name: "code-local",
    path: "/home/op/repos/widget",
    exec: "/home/op/.nvm/versions/node/v22.0.0/bin/ghostrail",
    interval: "5m",
    stopTimeoutSec: 900,
    searchPath: "/usr/bin:/bin",
    ...overrides,
  };
}

function pathDirective(unit: string): string {
  const lines = unit.split("\n").filter((l) => l.startsWith("Environment=PATH="));
  expect(lines.length).toBe(1);
  return lines[0] ?? "";
}

describe("servicePath: shape of the returned value", () => {
  const cases: Array<[string, string | undefined, string]> = [
    ["typical", "/usr/local/bin:/usr/bin:/bin", "/opt/gr/bin/ghostrail"],
    ["undefined inherited", undefined, "/opt/gr/bin/ghostrail"],
    ["undefined inherited, relative exec", undefined, "ghostrail"],
    ["empty inherited", "", ""],
    ["only separators", ":::", ""],
    ["only relative", "bin:./bin:../bin:sub/dir", ""],
    ["only hostile", '/a"b:/c\\d:/e\nf:/g\rh', ""],
    ["mixed junk", ':rel:/ok:/ok:/bad"one:', "/opt/gr/bin/ghostrail"],
    ["spaces kept", "/opt/my tools/bin:/usr/bin", "/opt/gr/bin/ghostrail"],
  ];

  for (const [label, inherited, exec] of cases) {
    it(`returns a well formed PATH for: ${label}`, () => {
      const result = servicePath(inherited, exec);

      expect(typeof result).toBe("string");
      // never empty
      expect(result).not.toBe("");
      // no empty entries anywhere, which also rules out leading/trailing colons
      expect(result.startsWith(":")).toBe(false);
      expect(result.endsWith(":")).toBe(false);
      expect(result.includes("::")).toBe(false);

      const list = entries(result);
      expect(list.length).toBeGreaterThan(0);
      for (const entry of list) {
        expect(entry).not.toBe("");
        // relative entries are dropped, so everything left is absolute
        expect(entry.startsWith("/")).toBe(true);
        for (const bad of FORBIDDEN) {
          if (bad === "'") continue; // only quote/backslash/newline/CR are named
          expect(entry.includes(bad)).toBe(false);
        }
      }
      // duplicates are dropped
      expect(new Set(list).size).toBe(list.length);
    });
  }

  it("is pure: the same inputs give the same result", () => {
    const a = servicePath("/usr/bin:/bin:rel::/usr/bin", "/opt/gr/bin/ghostrail");
    const b = servicePath("/usr/bin:/bin:rel::/usr/bin", "/opt/gr/bin/ghostrail");
    expect(a).toBe(b);
  });
});

describe("servicePath: the exec directory", () => {
  it("puts the directory of an absolute exec first", () => {
    const result = servicePath("/usr/local/bin:/usr/bin:/bin", "/opt/gr/bin/ghostrail");
    expect(result).toBe("/opt/gr/bin:/usr/local/bin:/usr/bin:/bin");
  });

  it("keeps the rest of the inherited order intact when prepending", () => {
    const result = servicePath("/z/bin:/a/bin:/m/bin", "/opt/gr/bin/ghostrail");
    expect(entries(result)).toEqual(["/opt/gr/bin", "/z/bin", "/a/bin", "/m/bin"]);
  });

  it("does not add the exec directory twice when it is already in the list", () => {
    const result = servicePath("/usr/bin:/opt/gr/bin:/bin", "/opt/gr/bin/ghostrail");
    expect(result).toBe("/usr/bin:/opt/gr/bin:/bin");
  });

  it("does not move the exec directory to the front when it is already in the list", () => {
    const result = servicePath("/usr/bin:/opt/gr/bin", "/opt/gr/bin/ghostrail");
    expect(entries(result)[0]).toBe("/usr/bin");
  });

  it("de-duplicates a repeated exec directory to its first occurrence", () => {
    const result = servicePath("/opt/gr/bin:/usr/bin:/opt/gr/bin", "/opt/gr/bin/ghostrail");
    expect(result).toBe("/opt/gr/bin:/usr/bin");
  });

  it("treats a prefix of the exec directory as a different entry", () => {
    const result = servicePath("/opt/gr", "/opt/gr/bin/ghostrail");
    expect(entries(result)).toEqual(["/opt/gr/bin", "/opt/gr"]);
  });

  it("is the only entry when nothing is inherited", () => {
    expect(servicePath(undefined, "/opt/gr/bin/ghostrail")).toBe("/opt/gr/bin");
    expect(servicePath("", "/opt/gr/bin/ghostrail")).toBe("/opt/gr/bin");
  });

  it("survives alongside inherited entries that are all dropped", () => {
    const result = servicePath(":rel:../up:", "/opt/gr/bin/ghostrail");
    expect(result).toBe("/opt/gr/bin");
  });

  it("does not prepend anything for a bare relative exec", () => {
    expect(servicePath("/usr/bin:/bin", "ghostrail")).toBe("/usr/bin:/bin");
  });

  it("does not prepend anything for a dotted relative exec", () => {
    expect(servicePath("/usr/bin:/bin", "./node_modules/.bin/ghostrail")).toBe("/usr/bin:/bin");
    expect(servicePath("/usr/bin:/bin", "../bin/ghostrail")).toBe("/usr/bin:/bin");
  });

  it("does not prepend anything for an empty exec", () => {
    expect(servicePath("/usr/bin:/bin", "")).toBe("/usr/bin:/bin");
  });

  it("falls back when the exec is relative and nothing else survives", () => {
    expect(servicePath(undefined, "ghostrail")).toBe(FALLBACK);
    expect(servicePath("", "./ghostrail")).toBe(FALLBACK);
  });

  it("handles an exec that sits at the filesystem root", () => {
    const result = servicePath("/usr/bin", "/ghostrail");
    expect(entries(result)[0]).toBe("/");
    expect(entries(result)).toContain("/usr/bin");
  });

  it("drops an exec directory that carries a forbidden character", () => {
    // Dropping beats half-escaping, per the spec, and that rule is about the
    // entries of the value, not about where an entry came from.
    const result = servicePath("/usr/bin", '/opt/say"hi/bin/ghostrail');
    expect(result).toBe("/usr/bin");
    expect(result.includes('"')).toBe(false);
  });

  it("falls back when the exec directory is the only candidate and it is hostile", () => {
    const result = servicePath(undefined, "/opt/back\\slash/bin/ghostrail");
    expect(result).toBe(FALLBACK);
  });

  it("keeps an exec directory containing a space", () => {
    const result = servicePath("/usr/bin", "/opt/my tools/bin/ghostrail");
    expect(entries(result)[0]).toBe("/opt/my tools/bin");
  });
});

describe("servicePath: dropping entries", () => {
  it("drops empty entries wherever they appear", () => {
    expect(servicePath(":/usr/bin::/bin:", "")).toBe("/usr/bin:/bin");
  });

  it("drops relative entries", () => {
    expect(servicePath("bin:/usr/bin:./x:../y:node_modules/.bin:/bin", "")).toBe("/usr/bin:/bin");
  });

  it("drops an entry containing a double quote", () => {
    expect(servicePath('/usr/bin:/opt/a"b/bin:/bin', "")).toBe("/usr/bin:/bin");
  });

  it("drops an entry containing a backslash", () => {
    expect(servicePath("/usr/bin:/opt/a\\b/bin:/bin", "")).toBe("/usr/bin:/bin");
  });

  it("drops an entry containing a newline", () => {
    expect(servicePath("/usr/bin:/opt/a\nb/bin:/bin", "")).toBe("/usr/bin:/bin");
  });

  it("drops an entry containing a carriage return", () => {
    expect(servicePath("/usr/bin:/opt/a\rb/bin:/bin", "")).toBe("/usr/bin:/bin");
  });

  it("drops the whole entry, not just the offending character", () => {
    const result = servicePath("/opt/keep\\me/bin:/usr/bin", "");
    expect(result).toBe("/usr/bin");
    expect(result.includes("keep")).toBe(false);
    expect(result.includes("me")).toBe(false);
  });

  it("drops duplicates and keeps the first occurrence", () => {
    expect(servicePath("/a/bin:/b/bin:/a/bin:/c/bin:/b/bin", "")).toBe("/a/bin:/b/bin:/c/bin");
  });

  it("does not drop an entry merely because it contains a space or a percent", () => {
    const result = servicePath("/opt/my tools/bin:/opt/100%/bin", "");
    expect(entries(result)).toEqual(["/opt/my tools/bin", "/opt/100%/bin"]);
  });

  it("does not double percent signs (that is the renderer\u2019s job)", () => {
    expect(servicePath("/opt/%h/bin", "")).toBe("/opt/%h/bin");
  });

  it("does not reorder surviving entries", () => {
    const result = servicePath("/z:/a:/m:/b", "");
    expect(entries(result)).toEqual(["/z", "/a", "/m", "/b"]);
  });
});

describe("servicePath: the fallback", () => {
  it("is exactly /usr/local/bin:/usr/bin:/bin", () => {
    expect(servicePath(undefined, "")).toBe(FALLBACK);
  });

  it("is used when every inherited entry is dropped", () => {
    expect(servicePath(':rel:/a"b:/c\\d:/e\nf:', "")).toBe(FALLBACK);
  });

  it("is not appended when at least one entry survives", () => {
    const result = servicePath("/opt/only/bin", "");
    expect(result).toBe("/opt/only/bin");
  });

  it("does not inject fallback directories that were not inherited", () => {
    const result = servicePath("/usr/bin", "/opt/gr/bin/ghostrail");
    expect(entries(result)).toEqual(["/opt/gr/bin", "/usr/bin"]);
    expect(entries(result)).not.toContain("/usr/local/bin");
    expect(entries(result)).not.toContain("/bin");
  });

  it("never throws on an undefined inherited PATH", () => {
    expect(() => servicePath(undefined, "/opt/gr/bin/ghostrail")).not.toThrow();
  });
});

describe("renderSystemdUnit: the PATH directive", () => {
  it("writes the search path quoted, exactly once", () => {
    const unit = renderSystemdUnit(makeSpec({ searchPath: "/opt/gr/bin:/usr/bin" }));
    expect(pathDirective(unit)).toBe('Environment=PATH="/opt/gr/bin:/usr/bin"');
  });

  it("keeps the quotes when an entry contains a space", () => {
    const unit = renderSystemdUnit(makeSpec({ searchPath: "/opt/my tools/bin:/usr/bin" }));
    expect(pathDirective(unit)).toBe('Environment=PATH="/opt/my tools/bin:/usr/bin"');
  });

  it("doubles a percent so systemd does not expand a specifier", () => {
    const unit = renderSystemdUnit(makeSpec({ searchPath: "/opt/%h/bin:/usr/bin" }));
    expect(pathDirective(unit)).toBe('Environment=PATH="/opt/%%h/bin:/usr/bin"');
  });

  it("doubles every percent, not only the first", () => {
    const unit = renderSystemdUnit(makeSpec({ searchPath: "/a/%h/%i/bin:/b/100%" }));
    expect(pathDirective(unit)).toBe('Environment=PATH="/a/%%h/%%i/bin:/b/100%%"');
  });

  it("does not leave a lone percent in the directive", () => {
    const unit = renderSystemdUnit(makeSpec({ searchPath: "/opt/%h/bin" }));
    expect(/(^|[^%])%([^%]|$)/.test(pathDirective(unit))).toBe(false);
  });

  it("puts the directive in the [Service] section", () => {
    const unit = renderSystemdUnit(makeSpec());
    const lines = unit.split("\n");
    const service = lines.indexOf("[Service]");
    const directive = lines.findIndex((l) => l.startsWith("Environment=PATH="));
    expect(service).toBeGreaterThanOrEqual(0);
    expect(directive).toBeGreaterThan(service);
    const nextSection = lines.findIndex((l, i) => i > service && /^\[.+\]$/.test(l));
    if (nextSection !== -1) expect(directive).toBeLessThan(nextSection);
  });

  it("leaves the rest of the unit intact", () => {
    const spec = makeSpec();
    const unit = renderSystemdUnit(spec);
    expect(unit).toContain(spec.name);
    expect(unit).toContain(`WorkingDirectory=${spec.path}`);
    expect(unit).toContain(`"${spec.exec}"`);
    expect(unit).toContain(String(spec.stopTimeoutSec));
    expect(unit).toContain(spec.interval);
  });

  it("is deterministic for the same spec", () => {
    expect(renderSystemdUnit(makeSpec())).toBe(renderSystemdUnit(makeSpec()));
  });

  it("changes only the PATH line when only the search path changes", () => {
    const a = renderSystemdUnit(makeSpec({ searchPath: "/usr/bin" })).split("\n");
    const b = renderSystemdUnit(makeSpec({ searchPath: "/opt/gr/bin:/usr/bin" })).split("\n");
    expect(a.length).toBe(b.length);
    const differing = a.map((line, i) => (line === b[i] ? null : line)).filter((l) => l !== null);
    expect(differing).toEqual(['Environment=PATH="/usr/bin"']);
  });

  it("renders a PATH built by servicePath without mangling it", () => {
    const value = servicePath("/usr/local/bin:/usr/bin:/bin", "/opt/gr/bin/ghostrail");
    const unit = renderSystemdUnit(makeSpec({ searchPath: value }));
    expect(pathDirective(unit)).toBe(`Environment=PATH="${value}"`);
  });
});
