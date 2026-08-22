import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseUnitStates } from "../../src/service/unit.js";

/**
 * Properties drawn from the spec's claims about `parseUnitStates`: it never
 * throws, it turns blank-line separated `systemctl show` records into unit
 * name -> active state, and a record with no `Id` is skipped rather than
 * fatal. Together those bound the result: at most one entry per record, every
 * key a real unit name, and the same input always parsing the same way.
 */

/** Records as the spec describes them: separated by blank lines. */
function recordCount(stdout: string): number {
  return stdout.split(/\r?\n[ \t]*\r?\n/).length;
}

function entries(map: Map<string, string>): [string, string][] {
  return [...map.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}

const NAME_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789-_".split("");

const unitId = fc
  .array(fc.constantFrom(...NAME_CHARS), { minLength: 1, maxLength: 14 })
  .map((cs) => `${cs.join("")}.service`);

const activeState = fc.constantFrom(
  "active",
  "inactive",
  "failed",
  "activating",
  "deactivating",
  "reloading",
);

const extraProperty = fc.constantFrom(
  "LoadState=loaded",
  "LoadState=not-found",
  "UnitFileState=enabled",
  "SubState=running",
  "ExecMainPID=4242",
  "Description=A ghostrail",
  "FragmentPath=/home/tim/.config/systemd/user/x.service",
  "ExecStart={ path=/usr/bin/ghostrail ; argv[]=/usr/bin/ghostrail watch }",
);

/** One `systemctl show` record, possibly missing its Id, in either order. */
const record = fc
  .record({
    id: fc.option(unitId, { nil: undefined }),
    state: activeState,
    extras: fc.array(extraProperty, { maxLength: 3 }),
    idFirst: fc.boolean(),
  })
  .map(({ id, state, extras, idFirst }) => {
    const core =
      id === undefined
        ? [`ActiveState=${state}`]
        : idFirst
          ? [`Id=${id}`, `ActiveState=${state}`]
          : [`ActiveState=${state}`, `Id=${id}`];
    return [...extras, ...core].join("\n");
  });

/** A whole command output: several records joined by blank lines. */
const systemctlOutput = fc.array(record, { maxLength: 6 }).map((records) => records.join("\n\n"));

/**
 * Deliberately messy strings: real newlines, stray `=`, empty lines and
 * fragments, so "never throws" is tested against more than tidy input.
 */
const messyString = fc
  .array(
    fc.oneof(
      fc.constantFrom(
        "\n",
        "\r\n",
        "\n\n",
        "=",
        "==",
        "Id=",
        "Id",
        "ActiveState=",
        "ActiveState",
        "a.service",
        "active",
        "inactive",
        " ",
        "\t",
        "",
      ),
      fc.string({ maxLength: 8 }),
    ),
    { maxLength: 40 },
  )
  .map((chunks) => chunks.join(""));

const anyString = fc.oneof(fc.string(), messyString, systemctlOutput);

describe("parseUnitStates properties", () => {
  it("never throws, for any string", () => {
    fc.assert(
      fc.property(anyString, (stdout) => {
        expect(() => parseUnitStates(stdout)).not.toThrow();
      }),
    );
  });

  it("always returns a Map of strings to strings", () => {
    fc.assert(
      fc.property(anyString, (stdout) => {
        const map = parseUnitStates(stdout);
        expect(map).toBeInstanceOf(Map);
        for (const [key, value] of map) {
          expect(typeof key).toBe("string");
          expect(typeof value).toBe("string");
        }
      }),
    );
  });

  it("never returns more entries than there are blank-line separated records", () => {
    fc.assert(
      fc.property(anyString, (stdout) => {
        expect(parseUnitStates(stdout).size).toBeLessThanOrEqual(recordCount(stdout));
      }),
    );
  });

  it("never returns an empty-string key", () => {
    fc.assert(
      fc.property(anyString, (stdout) => {
        for (const key of parseUnitStates(stdout).keys()) {
          expect(key.length).toBeGreaterThan(0);
          expect(key.trim()).toBe(key);
        }
      }),
    );
  });

  it("parses the same input to an equal map every time", () => {
    fc.assert(
      fc.property(anyString, (stdout) => {
        const first = parseUnitStates(stdout);
        const second = parseUnitStates(stdout);
        expect(entries(first)).toEqual(entries(second));
      }),
    );
  });

  it("returns fresh maps, so one caller cannot mutate another caller result", () => {
    fc.assert(
      fc.property(systemctlOutput, (stdout) => {
        const first = parseUnitStates(stdout);
        first.set("injected.service", "active");
        expect(parseUnitStates(stdout).has("injected.service")).toBe(false);
      }),
    );
  });

  it("only ever keys the map on an Id the input actually reported", () => {
    fc.assert(
      fc.property(systemctlOutput, (stdout) => {
        const reported = new Set(
          stdout
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter((line) => line.startsWith("Id="))
            .map((line) => line.slice("Id=".length).trim()),
        );
        for (const key of parseUnitStates(stdout).keys()) {
          expect(reported.has(key)).toBe(true);
        }
      }),
    );
  });

  it("finds every well-formed record, whichever order its properties came in", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(unitId, { minLength: 1, maxLength: 6 }),
        fc.array(activeState, { minLength: 6, maxLength: 6 }),
        fc.array(fc.boolean(), { minLength: 6, maxLength: 6 }),
        (ids, states, orders) => {
          const stdout = ids
            .map((id, i) => {
              const state = states[i % states.length];
              return orders[i % orders.length]
                ? `Id=${id}\nActiveState=${state}`
                : `ActiveState=${state}\nId=${id}`;
            })
            .join("\n\n");
          const map = parseUnitStates(stdout);
          expect(map.size).toBe(ids.length);
          ids.forEach((id, i) => {
            expect(map.get(id)).toBe(states[i % states.length]);
          });
        },
      ),
    );
  });

  it("is unaffected by trailing blank lines on the output", () => {
    fc.assert(
      fc.property(systemctlOutput, fc.integer({ min: 0, max: 4 }), (stdout, extra) => {
        const padded = stdout + "\n".repeat(extra);
        expect(entries(parseUnitStates(padded))).toEqual(entries(parseUnitStates(stdout)));
      }),
    );
  });
});
