import { describe, expect, it } from "vitest";
import { type UnitSpec, renderSystemdUnit } from "../../src/service/unit.js";

/**
 * Oracle: the "renderSystemdUnit" section of the `ghostrail start / stop /
 * status` spec (TJ-1545) and the module facade. The spec enumerates the
 * directives the unit must carry and what each one holds, so the assertions
 * below read values off the rendered text directive by directive rather than
 * pinning a whole-file snapshot the spec never fixes.
 */

const SPEC: UnitSpec = {
  name: "code-local",
  path: "/home/tim/Development/Projects/ghostrail",
  exec: "/home/tim/.nvm/versions/node/v22.12.0/bin/ghostrail",
  interval: "5m",
  stopTimeoutSec: 2100,
};

/** The value of the first `Key=` line, with surrounding whitespace removed. */
function directive(unit: string, key: string): string | undefined {
  const prefix = `${key}=`;
  for (const raw of unit.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith(prefix)) return line.slice(prefix.length);
  }
  return undefined;
}

/** Every value written for `Key=`, in file order. */
function directives(unit: string, key: string): string[] {
  const prefix = `${key}=`;
  const found: string[] = [];
  for (const raw of unit.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith(prefix)) found.push(line.slice(prefix.length));
  }
  return found;
}

/** The `[Section]` header a given whole line falls under. */
function sectionOf(unit: string, wanted: string): string | undefined {
  let current: string | undefined;
  for (const raw of unit.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("[") && line.endsWith("]")) current = line;
    else if (line === wanted) return current;
  }
  return undefined;
}

describe("renderSystemdUnit", () => {
  it("returns a non-empty unit file", () => {
    const unit = renderSystemdUnit(SPEC);
    expect(typeof unit).toBe("string");
    expect(unit.trim().length).toBeGreaterThan(0);
  });

  describe("Description", () => {
    it("names the ghostrail so `systemctl --user list-units` is readable", () => {
      const value = directive(renderSystemdUnit(SPEC), "Description");
      expect(value).toBeDefined();
      expect(value).toContain(SPEC.name);
    });

    it("carries a display name that is not slug-mangled", () => {
      // `name` is display-only per the spec: the slug lives in the unit file
      // NAME, not in the description.
      const unit = renderSystemdUnit({ ...SPEC, name: "Code Local (staging)" });
      expect(directive(unit, "Description")).toContain("Code Local (staging)");
    });
  });

  describe("WorkingDirectory", () => {
    it("is the repo path, because watch resolves config and .factory from it", () => {
      expect(directive(renderSystemdUnit(SPEC), "WorkingDirectory")).toBe(SPEC.path);
    });

    it("is written exactly once", () => {
      expect(directives(renderSystemdUnit(SPEC), "WorkingDirectory")).toHaveLength(1);
    });
  });

  describe("ExecStart", () => {
    it("uses the absolute exec path it was given", () => {
      const value = directive(renderSystemdUnit(SPEC), "ExecStart");
      expect(value).toBeDefined();
      expect(value?.startsWith(SPEC.exec)).toBe(true);
    });

    it("never falls back to a bare `ghostrail` off PATH", () => {
      // The spec is explicit: a bare `ghostrail` is not on a service
      // manager's PATH, and on an nvm install the real path is
      // version-specific.
      const value = directive(renderSystemdUnit(SPEC), "ExecStart") ?? "";
      expect(value.startsWith("/")).toBe(true);
      expect(value.startsWith("ghostrail")).toBe(false);
    });

    it("runs `watch --interval <interval>`", () => {
      const value = directive(renderSystemdUnit(SPEC), "ExecStart") ?? "";
      expect(value).toContain("watch");
      expect(value).toContain("--interval");
      expect(value).toContain("5m");
      expect(value).toContain("watch --interval 5m");
    });

    it("passes the interval string through verbatim", () => {
      for (const interval of ["30s", "90s", "1h", "15m"]) {
        const value = directive(renderSystemdUnit({ ...SPEC, interval }), "ExecStart") ?? "";
        expect(value).toContain(`--interval ${interval}`);
      }
    });

    it("does not substitute a different exec path for a differently-installed binary", () => {
      const exec = "/opt/homebrew/lib/node_modules/ghostrail/dist/bin.js";
      const value = directive(renderSystemdUnit({ ...SPEC, exec }), "ExecStart") ?? "";
      expect(value.startsWith(exec)).toBe(true);
    });

    it("is written exactly once", () => {
      expect(directives(renderSystemdUnit(SPEC), "ExecStart")).toHaveLength(1);
    });
  });

  describe("restart behaviour", () => {
    it("sets Restart=on-failure", () => {
      expect(directive(renderSystemdUnit(SPEC), "Restart")).toBe("on-failure");
    });

    it("sets a RestartSec delay so a crash loop backs off instead of spinning", () => {
      const value = directive(renderSystemdUnit(SPEC), "RestartSec");
      expect(value).toBeDefined();
      const seconds = Number(String(value).replace(/s$/, ""));
      expect(Number.isFinite(seconds)).toBe(true);
      expect(seconds).toBeGreaterThan(0);
    });
  });

  describe("TimeoutStopSec", () => {
    // The spec calls this the detail that will bite: a manager that gives up
    // sooner than the tick takes SIGKILLs a live agent run, orphaning its
    // container and leaving the tracker issue claimed by a bot that no
    // longer exists. So the rendered value must be the number handed in,
    // never a default, a clamp, or a truncation.
    function stopSeconds(unit: string): number {
      const value = directive(unit, "TimeoutStopSec");
      expect(value).toBeDefined();
      expect(String(value)).toMatch(/^\d+s?$/);
      return Number(String(value).replace(/s$/, ""));
    }

    it("is exactly the stopTimeoutSec it was given", () => {
      expect(stopSeconds(renderSystemdUnit(SPEC))).toBe(SPEC.stopTimeoutSec);
    });

    it("carries a 30 minute agent timeout plus headroom through in full", () => {
      // 30m agent timeout -> 1800 + 300 headroom.
      expect(stopSeconds(renderSystemdUnit({ ...SPEC, stopTimeoutSec: 2100 }))).toBe(2100);
    });

    it("does not clamp a long timeout down to a systemd-ish default", () => {
      for (const stopTimeoutSec of [600, 1234, 5400, 86_400]) {
        expect(stopSeconds(renderSystemdUnit({ ...SPEC, stopTimeoutSec }))).toBe(stopTimeoutSec);
      }
      const rendered = renderSystemdUnit({ ...SPEC, stopTimeoutSec: 5400 });
      expect(directive(rendered, "TimeoutStopSec")).not.toBe("90");
    });

    it("is written exactly once, so no later line can override it", () => {
      expect(directives(renderSystemdUnit(SPEC), "TimeoutStopSec")).toHaveLength(1);
    });

    it("changes the rendered unit when the timeout changes", () => {
      // Follows from determinism plus "TimeoutStopSec is stopTimeoutSec":
      // this is what lets the never-clobber check notice a real change.
      const a = renderSystemdUnit({ ...SPEC, stopTimeoutSec: 600 });
      const b = renderSystemdUnit({ ...SPEC, stopTimeoutSec: 2100 });
      expect(a).not.toBe(b);
    });
  });

  describe("[Install]", () => {
    it("has an [Install] section", () => {
      expect(renderSystemdUnit(SPEC)).toContain("[Install]");
    });

    it('sets WantedBy=default.target so enable means "start at login"', () => {
      expect(directive(renderSystemdUnit(SPEC), "WantedBy")).toBe("default.target");
    });

    it("puts WantedBy inside [Install], where systemd enable reads it", () => {
      const unit = renderSystemdUnit(SPEC);
      expect(sectionOf(unit, "WantedBy=default.target")).toBe("[Install]");
    });
  });

  describe("determinism", () => {
    it("renders the same spec identically on repeated calls", () => {
      expect(renderSystemdUnit(SPEC)).toBe(renderSystemdUnit(SPEC));
    });

    it("renders two structurally equal specs identically", () => {
      // This is what lets an unchanged unit be detected and left alone.
      const a: UnitSpec = { ...SPEC };
      const b: UnitSpec = {
        stopTimeoutSec: SPEC.stopTimeoutSec,
        interval: SPEC.interval,
        exec: SPEC.exec,
        path: SPEC.path,
        name: SPEC.name,
      };
      expect(renderSystemdUnit(a)).toBe(renderSystemdUnit(b));
    });

    it("embeds nothing that varies between renders", () => {
      const renders = new Set([
        renderSystemdUnit(SPEC),
        renderSystemdUnit(SPEC),
        renderSystemdUnit({ ...SPEC }),
      ]);
      expect(renders.size).toBe(1);
    });
  });

  describe("paths are written as-is", () => {
    // "systemd unit files are not shell, and a path containing a space is
    // legal in WorkingDirectory=."
    const spaced: UnitSpec = {
      ...SPEC,
      path: "/home/tim/My Projects/ghost rail",
      exec: "/home/tim/My Tools/bin/ghostrail",
    };

    it("writes a working directory containing a space unquoted and unescaped", () => {
      const unit = renderSystemdUnit(spaced);
      expect(directive(unit, "WorkingDirectory")).toBe("/home/tim/My Projects/ghost rail");
    });

    it("does not backslash-escape the space", () => {
      expect(renderSystemdUnit(spaced)).not.toContain("My\\ Projects");
      expect(renderSystemdUnit(spaced)).not.toContain("ghost\\ rail");
    });

    it("does not wrap the path in quotes", () => {
      const unit = renderSystemdUnit(spaced);
      expect(unit).not.toContain('WorkingDirectory="');
      expect(unit).not.toContain("WorkingDirectory='");
    });

    it("writes an exec path containing a space as-is too", () => {
      const value = directive(renderSystemdUnit(spaced), "ExecStart") ?? "";
      expect(value.startsWith("/home/tim/My Tools/bin/ghostrail")).toBe(true);
      expect(value).not.toContain("My\\ Tools");
      expect(value.startsWith('"')).toBe(false);
      expect(value.startsWith("'")).toBe(false);
    });
  });

  // --- Undetermined by the spec ------------------------------------------

  // The spec now fixes the layout: this file is meant to be read and diffed by
  // the person whose machine runs it.
  it("orders the sections [Unit], [Service], [Install]", () => {
    const unit = renderSystemdUnit(SPEC);
    expect(unit.indexOf("[Unit]")).toBeLessThan(unit.indexOf("[Service]"));
    expect(unit.indexOf("[Service]")).toBeLessThan(unit.indexOf("[Install]"));
    expect(unit.startsWith("[Unit]")).toBe(true);
  });

  it("describes the ghostrail by name", () => {
    expect(renderSystemdUnit({ ...SPEC, name: "testbotpro" })).toContain(
      "Description=ghostrail factory (testbotpro)",
    );
  });

  it("backs off a crash loop with RestartSec=30", () => {
    expect(renderSystemdUnit(SPEC)).toContain("RestartSec=30");
  });

  it("separates each section with a single blank line", () => {
    const unit = renderSystemdUnit(SPEC);
    expect(unit).toContain("\n\n[Service]\n");
    expect(unit).toContain("\n\n[Install]\n");
    expect(unit).not.toContain("\n\n\n");
  });
});
