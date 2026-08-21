import { describe, expect, it } from "vitest";
import { parseUnitStates } from "../../src/service/unit.js";

/**
 * Oracle: the "parseUnitStates" section of the `ghostrail start / stop /
 * status` spec (TJ-1545). It parses
 * `systemctl --user show --property=Id --property=ActiveState` for several
 * units into unit name -> active state, and the spec lists exactly what it has
 * to tolerate: records separated by blank lines, properties in any order,
 * unknown extra properties, a unit that does not exist (reported as
 * `inactive`), and a record with no `Id` (skipped rather than fatal). It never
 * throws.
 */

describe("parseUnitStates", () => {
  it("returns a Map", () => {
    expect(parseUnitStates("Id=a.service\nActiveState=active\n")).toBeInstanceOf(Map);
  });

  it("parses a single record", () => {
    const map = parseUnitStates("Id=ghostrail-code-local-1a2b3c4d.service\nActiveState=active\n");
    expect(map.size).toBe(1);
    expect(map.get("ghostrail-code-local-1a2b3c4d.service")).toBe("active");
  });

  it("parses several records separated by blank lines", () => {
    const out = [
      "Id=ghostrail-a-00000001.service",
      "ActiveState=active",
      "",
      "Id=ghostrail-b-00000002.service",
      "ActiveState=inactive",
      "",
      "Id=ghostrail-c-00000003.service",
      "ActiveState=failed",
      "",
    ].join("\n");
    const map = parseUnitStates(out);
    expect(map.size).toBe(3);
    expect(map.get("ghostrail-a-00000001.service")).toBe("active");
    expect(map.get("ghostrail-b-00000002.service")).toBe("inactive");
    expect(map.get("ghostrail-c-00000003.service")).toBe("failed");
  });

  it("accepts properties in any order, including ActiveState before Id", () => {
    const out = "ActiveState=active\nId=ghostrail-a-00000001.service\n";
    expect(parseUnitStates(out).get("ghostrail-a-00000001.service")).toBe("active");
  });

  it("accepts a mix of orderings across records", () => {
    const out = [
      "ActiveState=active",
      "Id=first.service",
      "",
      "Id=second.service",
      "ActiveState=failed",
      "",
      "ActiveState=inactive",
      "Id=third.service",
    ].join("\n");
    const map = parseUnitStates(out);
    expect(map.size).toBe(3);
    expect(map.get("first.service")).toBe("active");
    expect(map.get("second.service")).toBe("failed");
    expect(map.get("third.service")).toBe("inactive");
  });

  it("tolerates unknown extra properties interleaved between the two it wants", () => {
    const out = [
      "LoadState=loaded",
      "Id=ghostrail-a-00000001.service",
      "UnitFileState=enabled",
      "FragmentPath=/home/tim/.config/systemd/user/ghostrail-a-00000001.service",
      "ActiveState=active",
      "SubState=running",
      "ExecMainPID=4242",
    ].join("\n");
    const map = parseUnitStates(out);
    expect(map.size).toBe(1);
    expect(map.get("ghostrail-a-00000001.service")).toBe("active");
  });

  it("keeps only unit names as keys, never extra property names or values", () => {
    const out = [
      "Description=A ghostrail",
      "Id=ghostrail-a-00000001.service",
      "ActiveState=active",
      "SubState=running",
    ].join("\n");
    expect([...parseUnitStates(out).keys()]).toEqual(["ghostrail-a-00000001.service"]);
  });

  it("skips a record with no Id rather than treating it as fatal", () => {
    const out = [
      "ActiveState=active",
      "LoadState=not-found",
      "",
      "Id=ghostrail-b-00000002.service",
      "ActiveState=inactive",
    ].join("\n");
    const map = parseUnitStates(out);
    expect(map.size).toBe(1);
    expect(map.get("ghostrail-b-00000002.service")).toBe("inactive");
  });

  it("skips an Id-less record in the middle without losing the records around it", () => {
    const out = [
      "Id=first.service",
      "ActiveState=active",
      "",
      "ActiveState=inactive",
      "LoadState=not-found",
      "",
      "Id=third.service",
      "ActiveState=failed",
    ].join("\n");
    const map = parseUnitStates(out);
    expect(map.size).toBe(2);
    expect(map.get("first.service")).toBe("active");
    expect(map.get("third.service")).toBe("failed");
  });

  it("reports a unit that does not exist as inactive, not as a failure", () => {
    // systemd answers for a unit it has never heard of with
    // ActiveState=inactive and LoadState=not-found.
    const out = [
      "Id=ghostrail-gone-deadbeef.service",
      "LoadState=not-found",
      "ActiveState=inactive",
      "SubState=dead",
    ].join("\n");
    const map = parseUnitStates(out);
    expect(map.get("ghostrail-gone-deadbeef.service")).toBe("inactive");
  });

  it("returns an empty map for empty input", () => {
    const map = parseUnitStates("");
    expect(map).toBeInstanceOf(Map);
    expect(map.size).toBe(0);
  });

  it("returns an empty map for whitespace-only input", () => {
    for (const out of ["\n", "   ", "\n\n\n", " \n\t\n  \n", "\r\n\r\n"]) {
      const map = parseUnitStates(out);
      expect(map.size).toBe(0);
    }
  });

  it("ignores lines with no `=` instead of choking on them", () => {
    const out = [
      "Id=ghostrail-a-00000001.service",
      "this line has no equals sign",
      "ActiveState=active",
      "",
      "-- boundary --",
      "",
      "Id=ghostrail-b-00000002.service",
      "ActiveState=inactive",
    ].join("\n");
    const map = parseUnitStates(out);
    expect(map.get("ghostrail-a-00000001.service")).toBe("active");
    expect(map.get("ghostrail-b-00000002.service")).toBe("inactive");
  });

  it("returns an empty map when nothing in the input is a property line", () => {
    expect(parseUnitStates("Failed to get properties: no such unit\n").size).toBe(0);
  });

  it("splits a property line on the first `=` only", () => {
    // Real `systemctl show` emits values full of `=`, for example
    // ExecStart={ path=/usr/bin/x ; argv[]=... }.
    const out = [
      "Id=ghostrail-a-00000001.service",
      "ExecStart={ path=/usr/bin/ghostrail ; argv[]=/usr/bin/ghostrail watch --interval=5m }",
      "Environment=FOO=bar=baz",
      "ActiveState=active",
    ].join("\n");
    const map = parseUnitStates(out);
    expect(map.size).toBe(1);
    expect(map.get("ghostrail-a-00000001.service")).toBe("active");
  });

  it("keeps a value containing `=` whole rather than splitting it apart", () => {
    const map = parseUnitStates("Id=odd=name.service\nActiveState=active\n");
    expect(map.get("odd=name.service")).toBe("active");
  });

  it("trims surrounding whitespace off names and states", () => {
    const out = ["Id=  ghostrail-a-00000001.service  ", "ActiveState=  active  "].join("\n");
    const map = parseUnitStates(out);
    expect(map.get("ghostrail-a-00000001.service")).toBe("active");
  });

  it("handles CRLF line endings", () => {
    const out =
      "Id=ghostrail-a-00000001.service\r\nActiveState=active\r\n\r\nId=ghostrail-b-00000002.service\r\nActiveState=inactive\r\n";
    const map = parseUnitStates(out);
    expect(map.size).toBe(2);
    expect(map.get("ghostrail-a-00000001.service")).toBe("active");
    expect(map.get("ghostrail-b-00000002.service")).toBe("inactive");
    // No key or value should carry a stray carriage return.
    for (const key of map.keys()) expect(key).not.toContain("\r");
    for (const value of map.values()) expect(value).not.toContain("\r");
  });

  it("handles CRLF with properties in reverse order", () => {
    const out = "ActiveState=failed\r\nId=ghostrail-a-00000001.service\r\n";
    expect(parseUnitStates(out).get("ghostrail-a-00000001.service")).toBe("failed");
  });

  it("does not merge two records into one when the blank line is padded", () => {
    const out = [
      "Id=first.service",
      "ActiveState=active",
      "   ",
      "Id=second.service",
      "ActiveState=inactive",
    ].join("\n");
    const map = parseUnitStates(out);
    expect(map.size).toBe(2);
    expect(map.get("first.service")).toBe("active");
    expect(map.get("second.service")).toBe("inactive");
  });

  it("tolerates leading and trailing blank lines around the real records", () => {
    const out = "\n\nId=first.service\nActiveState=active\n\n\n";
    const map = parseUnitStates(out);
    expect(map.size).toBe(1);
    expect(map.get("first.service")).toBe("active");
  });

  it("never throws, whatever the command emitted", () => {
    const inputs = [
      "",
      "   ",
      "=",
      "=value",
      "Id=",
      "Id",
      "ActiveState=",
      "\n\n=\n\n",
      "Id=a.service",
      "Id=a.service\n\n\n\nActiveState=active",
      " binary garbage ",
      "Id=unicode-name.service\nActiveState=active",
      "a".repeat(10_000),
    ];
    for (const input of inputs) {
      expect(() => parseUnitStates(input)).not.toThrow();
      expect(parseUnitStates(input)).toBeInstanceOf(Map);
    }
  });

  it("parses the same input to the same map every time", () => {
    const out = "Id=first.service\nActiveState=active\n\nId=second.service\nActiveState=inactive\n";
    expect([...parseUnitStates(out).entries()]).toEqual([...parseUnitStates(out).entries()]);
  });

  // --- Undetermined by the spec ------------------------------------------

  // All three are now stated: the unit exists so say so, later output
  // supersedes earlier, and a caller iterating gets the order it asked in.
  it('maps an Id with no ActiveState to "unknown" rather than dropping it', () => {
    expect(parseUnitStates("Id=a.service\n").get("a.service")).toBe("unknown");
  });

  it("keeps the last record when an Id repeats", () => {
    const out = parseUnitStates(
      "Id=a.service\nActiveState=active\n\nId=a.service\nActiveState=failed\n",
    );
    expect(out.get("a.service")).toBe("failed");
    expect(out.size).toBe(1);
  });

  it("preserves the order the records appeared in", () => {
    const out = parseUnitStates(
      "Id=c.service\nActiveState=active\n\nId=a.service\nActiveState=inactive\n\nId=b.service\nActiveState=failed\n",
    );
    expect([...out.keys()]).toEqual(["c.service", "a.service", "b.service"]);
  });
});
