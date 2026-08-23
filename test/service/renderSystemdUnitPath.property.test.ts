/**
 * Property tests for `servicePath` / `renderSystemdUnit`, derived only from
 * the spec "a generated service unit carries a usable PATH" (TJ-1563).
 *
 * The oracle here is the spec text, never the implementation. Every
 * `fc.assert` is seeded (42) and capped at 100 runs so failures reproduce.
 */
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type UnitSpec, renderSystemdUnit, servicePath } from "../../src/service/unit.js";

const RUNS = { seed: 42, numRuns: 100 } as const;

const FALLBACK = "/usr/local/bin:/usr/bin:/bin";
const FORBIDDEN = ['"', "\\", "\n", "\r"] as const;

/** posix dirname, kept local so the test never imports what it is testing. */
function dirOf(p: string): string {
  const i = p.lastIndexOf("/");
  if (i < 0) return "";
  if (i === 0) return "/";
  return p.slice(0, i);
}

const SEG_CHARS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-";

const seg = fc.string({
  unit: fc.constantFrom(...SEG_CHARS.split("")),
  minLength: 1,
  maxLength: 8,
});

/** An absolute directory with no colon and no forbidden character. */
const absDir = fc.array(seg, { minLength: 1, maxLength: 4 }).map((parts) => `/${parts.join("/")}`);

/** A relative entry. A PATH lookup resolves these against the cwd. */
const relDir = fc.array(seg, { minLength: 1, maxLength: 3 }).map((parts) => parts.join("/"));

/** An absolute-looking entry poisoned with a quoting-hostile character. */
const poisonedDir = fc
  .tuple(absDir, fc.constantFrom(...FORBIDDEN), seg)
  .map(([d, bad, tail]) => `${d}${bad}${tail}`);

/** Every entry the spec says must be dropped. */
const droppedEntry = fc.oneof(relDir, fc.constant(""), poisonedDir);

const anyEntry = fc.oneof(absDir, droppedEntry);

const inheritedFrom = (entry: fc.Arbitrary<string>) =>
  fc.array(entry, { minLength: 0, maxLength: 8 }).map((e) => e.join(":"));

const absExec = fc.tuple(absDir, seg).map(([d, f]) => `${d}/${f}`);
const relExec = fc.oneof(relDir, fc.constant(""), seg);
const anyExec = fc.oneof(absExec, relExec);

const entriesOf = (path: string) => path.split(":");

describe("servicePath (property)", () => {
  it("never returns an empty PATH and never emits an empty entry", () => {
    fc.assert(
      fc.property(
        fc.option(inheritedFrom(anyEntry), { nil: undefined }),
        anyExec,
        (inherited, exec) => {
          const out = servicePath(inherited, exec);
          expect(out).not.toBe("");
          for (const entry of entriesOf(out)) {
            expect(entry).not.toBe("");
          }
        },
      ),
      RUNS,
    );
  });

  it("drops relative entries: every surviving entry is absolute", () => {
    fc.assert(
      fc.property(
        fc.option(inheritedFrom(anyEntry), { nil: undefined }),
        anyExec,
        (inherited, exec) => {
          for (const entry of entriesOf(servicePath(inherited, exec))) {
            expect(entry.startsWith("/")).toBe(true);
          }
        },
      ),
      RUNS,
    );
  });

  it("drops entries containing a quote, backslash, newline, or carriage return", () => {
    fc.assert(
      fc.property(
        fc.option(inheritedFrom(anyEntry), { nil: undefined }),
        anyExec,
        (inherited, exec) => {
          const out = servicePath(inherited, exec);
          for (const bad of FORBIDDEN) {
            expect(out.includes(bad)).toBe(false);
          }
        },
      ),
      RUNS,
    );
  });

  it("drops duplicates, keeping the first occurrence", () => {
    fc.assert(
      fc.property(
        fc.array(absDir, { minLength: 1, maxLength: 5 }),
        fc.array(fc.nat({ max: 4 }), { minLength: 0, maxLength: 6 }),
        anyExec,
        (dirs, repeats, exec) => {
          const withDupes = [...dirs, ...repeats.map((i) => dirs[i % dirs.length])];
          const out = entriesOf(servicePath(withDupes.join(":"), exec));
          expect(new Set(out).size).toBe(out.length);
        },
      ),
      RUNS,
    );
  });

  it("preserves the relative order of the inherited entries that survive", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(absDir, { minLength: 0, maxLength: 5 }),
        fc.array(droppedEntry, { minLength: 0, maxLength: 4 }),
        anyExec,
        (good, junk, exec) => {
          // Interleave the survivors with entries that must be dropped.
          const mixed: string[] = [];
          const maxLen = Math.max(good.length, junk.length);
          for (let i = 0; i < maxLen; i++) {
            const bad = junk[i];
            if (bad !== undefined) mixed.push(bad);
            const ok = good[i];
            if (ok !== undefined) mixed.push(ok);
          }
          const out = entriesOf(servicePath(mixed.join(":"), exec));
          const kept = out.filter((e) => good.includes(e));
          expect(kept).toEqual(good);
        },
      ),
      RUNS,
    );
  });

  it("puts the directory of an absolute exec first when it is not already listed", () => {
    fc.assert(
      fc.property(fc.array(anyEntry, { minLength: 0, maxLength: 6 }), absExec, (entries, exec) => {
        const dir = dirOf(exec);
        fc.pre(!entries.includes(dir));
        const out = entriesOf(servicePath(entries.join(":"), exec));
        expect(out[0]).toBe(dir);
      }),
      RUNS,
    );
  });

  it("does not prepend the exec directory when it is already in the list", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(absDir, { minLength: 2, maxLength: 5 }),
        seg,
        fc.nat({ max: 4 }),
        (dirs, file, pick) => {
          const at = pick % dirs.length;
          fc.pre(at !== 0);
          const exec = `${dirs[at]}/${file}`;
          const out = entriesOf(servicePath(dirs.join(":"), exec));
          // No duplicate, and the first inherited survivor still leads.
          expect(out.filter((e) => e === dirs[at]).length).toBe(1);
          expect(out[0]).toBe(dirs[0]);
        },
      ),
      RUNS,
    );
  });

  it("never adds a directory of its own when exec is relative", () => {
    fc.assert(
      fc.property(fc.uniqueArray(absDir, { minLength: 1, maxLength: 5 }), relExec, (dirs, exec) => {
        const out = entriesOf(servicePath(dirs.join(":"), exec));
        expect(out).toEqual(dirs);
      }),
      RUNS,
    );
  });

  it("falls back to /usr/local/bin:/usr/bin:/bin when nothing survives", () => {
    fc.assert(
      fc.property(
        fc.option(inheritedFrom(droppedEntry), { nil: undefined }),
        relExec,
        (inherited, exec) => {
          expect(servicePath(inherited, exec)).toBe(FALLBACK);
        },
      ),
      RUNS,
    );
  });

  it("treats an undefined inherited PATH as the no-entries case, not an error", () => {
    fc.assert(
      fc.property(anyExec, (exec) => {
        expect(servicePath(undefined, exec)).toBe(servicePath("", exec));
      }),
      RUNS,
    );
  });

  it("emits nothing that was not inherited or the exec directory", () => {
    fc.assert(
      fc.property(fc.array(anyEntry, { minLength: 1, maxLength: 6 }), absExec, (entries, exec) => {
        const allowed = new Set([...entries, dirOf(exec)]);
        const out = entriesOf(servicePath(entries.join(":"), exec));
        fc.pre(out.join(":") !== FALLBACK);
        for (const entry of out) {
          expect(allowed.has(entry)).toBe(true);
        }
      }),
      RUNS,
    );
  });

  it("is idempotent: feeding its own output back changes nothing", () => {
    fc.assert(
      fc.property(
        fc.option(inheritedFrom(anyEntry), { nil: undefined }),
        anyExec,
        (inherited, exec) => {
          const once = servicePath(inherited, exec);
          expect(servicePath(once, exec)).toBe(once);
        },
      ),
      RUNS,
    );
  });

  it("is deterministic for identical inputs", () => {
    fc.assert(
      fc.property(
        fc.option(inheritedFrom(anyEntry), { nil: undefined }),
        anyExec,
        (inherited, exec) => {
          expect(servicePath(inherited, exec)).toBe(servicePath(inherited, exec));
        },
      ),
      RUNS,
    );
  });
});

/** A searchPath as `servicePath` would hand one over, plus awkward-but-legal bits. */
const searchPathArb = fc
  .array(
    fc.oneof(
      absDir,
      fc
        .tuple(absDir, seg)
        .map(([d, s]) => `${d}/${s} ${s}`), // a space
      fc
        .tuple(absDir, seg)
        .map(([d, s]) => `${d}/%${s}`), // a specifier
      fc.tuple(absDir, seg).map(([d, s]) => `${d}/%%${s}`),
      fc.constant("/home/%h/bin"),
    ),
    { minLength: 1, maxLength: 5 },
  )
  .map((parts) => parts.join(":"));

const repoArb = fc.constantFrom(
  "github.com/acme/widgets",
  "gitlab.com/group/sub/repo",
  "local:/home/user/repos/example",
);

const unitSpecArb: fc.Arbitrary<UnitSpec> = fc.record({
  name: fc.string({
    unit: fc.constantFrom(...`${SEG_CHARS} `.split("")),
    minLength: 1,
    maxLength: 20,
  }),
  repo: repoArb,
  path: absDir,
  exec: absExec,
  interval: fc
    .tuple(fc.integer({ min: 1, max: 999 }), fc.constantFrom("s", "m", "h"))
    .map(([n, u]) => `${n}${u}`),
  stopTimeoutSec: fc.integer({ min: 1, max: 86_400 }),
  searchPath: searchPathArb,
});

const pathLines = (unit: string) =>
  unit.split("\n").filter((l) => l.trimStart().startsWith("Environment=PATH="));

/** The one PATH directive, or a failure saying it was missing. */
const pathLine = (unit: string): string => {
  const [line] = pathLines(unit);
  if (line === undefined) throw new Error("no Environment=PATH= directive in the rendered unit");
  return line;
};

describe("renderSystemdUnit (property)", () => {
  it("writes the PATH directive exactly once", () => {
    fc.assert(
      fc.property(unitSpecArb, (spec) => {
        const unit = renderSystemdUnit(spec);
        expect(unit.split("Environment=PATH=").length - 1).toBe(1);
        expect(pathLines(unit)).toHaveLength(1);
      }),
      RUNS,
    );
  });

  it("quotes the PATH value so a space cannot split it into a second assignment", () => {
    fc.assert(
      fc.property(unitSpecArb, (spec) => {
        const line = pathLine(renderSystemdUnit(spec));
        const value = line.trim().slice("Environment=PATH=".length);
        expect(value.startsWith('"')).toBe(true);
        expect(value.endsWith('"')).toBe(true);
      }),
      RUNS,
    );
  });

  it("doubles every % so systemd expands no specifier", () => {
    fc.assert(
      fc.property(unitSpecArb, (spec) => {
        const line = pathLine(renderSystemdUnit(spec));
        const value = line.trim().slice("Environment=PATH=".length + 1, -1);
        const percents = (s: string) => (s.match(/%/g) ?? []).length;
        expect(percents(value)).toBe(2 * percents(spec.searchPath));
        // No lone % survives: every run of % has even length.
        for (const run of value.match(/%+/g) ?? []) {
          expect(run.length % 2).toBe(0);
        }
      }),
      RUNS,
    );
  });

  it("round-trips: un-doubling the written value recovers searchPath exactly", () => {
    fc.assert(
      fc.property(unitSpecArb, (spec) => {
        const line = pathLine(renderSystemdUnit(spec));
        const value = line.trim().slice("Environment=PATH=".length + 1, -1);
        expect(value.replaceAll("%%", "%")).toBe(spec.searchPath);
      }),
      RUNS,
    );
  });

  it("places the PATH directive inside the [Service] section", () => {
    fc.assert(
      fc.property(unitSpecArb, (spec) => {
        const lines = renderSystemdUnit(spec).split("\n");
        const service = lines.findIndex((l) => l.trim() === "[Service]");
        const path = lines.findIndex((l) => l.trimStart().startsWith("Environment=PATH="));
        expect(service).toBeGreaterThanOrEqual(0);
        expect(path).toBeGreaterThan(service);
        const nextSection = lines.findIndex((l, i) => i > service && /^\[.+\]$/.test(l.trim()));
        if (nextSection >= 0) expect(path).toBeLessThan(nextSection);
      }),
      RUNS,
    );
  });

  it("changes nothing but the PATH line when only searchPath differs", () => {
    fc.assert(
      fc.property(unitSpecArb, searchPathArb, (spec, other) => {
        const strip = (u: string) =>
          u
            .split("\n")
            .filter((l) => !l.trimStart().startsWith("Environment=PATH="))
            .join("\n");
        expect(strip(renderSystemdUnit({ ...spec, searchPath: other }))).toBe(
          strip(renderSystemdUnit(spec)),
        );
      }),
      RUNS,
    );
  });

  it("is deterministic: the same spec renders byte-identical output", () => {
    fc.assert(
      fc.property(unitSpecArb, (spec) => {
        expect(renderSystemdUnit({ ...spec })).toBe(renderSystemdUnit({ ...spec }));
      }),
      RUNS,
    );
  });

  it("keeps the rest of the unit: description, working directory, quoted absolute ExecStart, stop timeout", () => {
    fc.assert(
      fc.property(unitSpecArb, (spec) => {
        const unit = renderSystemdUnit(spec);
        const lines = unit.split("\n");
        const execLine = lines.find((l) => l.trimStart().startsWith("ExecStart="));
        expect(execLine).toBeDefined();
        expect(execLine as string).toContain(`"${spec.exec}"`);
        expect(spec.exec.startsWith("/")).toBe(true);

        const descLine = lines.find((l) => l.trimStart().startsWith("Description="));
        expect(descLine).toBeDefined();
        expect(descLine as string).toContain(spec.name);

        const wdLine = lines.find((l) => l.trimStart().startsWith("WorkingDirectory="));
        expect(wdLine).toBeDefined();
        expect(wdLine as string).toContain(spec.path);

        expect(unit).toContain(String(spec.stopTimeoutSec));
      }),
      RUNS,
    );
  });

  it("orders description, working directory and ExecStart the same way every time", () => {
    fc.assert(
      fc.property(unitSpecArb, (spec) => {
        const lines = renderSystemdUnit(spec).split("\n");
        const at = (prefix: string) => lines.findIndex((l) => l.trimStart().startsWith(prefix));
        const desc = at("Description=");
        const wd = at("WorkingDirectory=");
        const exec = at("ExecStart=");
        expect(desc).toBeGreaterThanOrEqual(0);
        expect(wd).toBeGreaterThan(desc);
        expect(exec).toBeGreaterThan(wd);
      }),
      RUNS,
    );
  });

  it("never emits an empty PATH value", () => {
    fc.assert(
      fc.property(unitSpecArb, (spec) => {
        const unit = renderSystemdUnit(spec);
        expect(unit).not.toContain('Environment=PATH=""');
      }),
      RUNS,
    );
  });

  it("end to end: a unit built from servicePath carries no unquoted or relative entry", () => {
    fc.assert(
      fc.property(
        fc.option(inheritedFrom(anyEntry), { nil: undefined }),
        absExec,
        unitSpecArb,
        (inherited, exec, base) => {
          const searchPath = servicePath(inherited, exec);
          const unit = renderSystemdUnit({ ...base, exec, searchPath });
          const line = pathLine(unit);
          const value = line.trim().slice("Environment=PATH=".length + 1, -1);
          expect(value.includes('"')).toBe(false);
          expect(value.includes("\\")).toBe(false);
          for (const entry of value.split(":")) {
            expect(entry).not.toBe("");
            expect(entry.startsWith("/")).toBe(true);
          }
        },
      ),
      RUNS,
    );
  });
});
