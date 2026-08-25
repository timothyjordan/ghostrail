import { describe, expect, it } from "vitest";
import {
  hasFailure,
  orderedFixes,
  renderDoctorJson,
  renderDoctorText,
} from "../../src/doctor/report.js";
import type { DoctorReport } from "../../src/doctor/types.js";

/** Contract: specs/doctor-command.spec.md, "Ordering and output". */

const report: DoctorReport = {
  checks: [
    { id: "config", label: "config", status: "pass", detail: "ghostrail.toml parses" },
    {
      id: "gate",
      label: "gate",
      status: "warn",
      detail: "no matching script for: pnpm typecheck",
      fix: "add the missing script",
    },
    {
      id: "credential:linear",
      label: "credential (linear)",
      status: "fail",
      detail: "LINEAR_API_KEY is not set",
      fix: "ghostrail secrets-setup --write",
    },
    {
      id: "probe:claude-auth",
      label: "probe (claude auth)",
      status: "fail",
      detail: "401 Invalid bearer token",
      fix: "claude setup-token",
    },
  ],
};

describe("hasFailure", () => {
  it("is true when any check failed", () => {
    expect(hasFailure(report)).toBe(true);
  });

  it("is false when every check passed or warned", () => {
    expect(hasFailure({ checks: report.checks.slice(0, 2) })).toBe(false);
  });
});

describe("orderedFixes", () => {
  it("lists every fail check's fix before every warn check's fix, in check order", () => {
    expect(orderedFixes(report)).toEqual([
      "ghostrail secrets-setup --write",
      "claude setup-token",
      "add the missing script",
    ]);
  });

  it("contributes nothing for a check with no fix", () => {
    const passOnly: DoctorReport = {
      checks: [{ id: "config", label: "config", status: "pass", detail: "ok" }],
    };
    expect(orderedFixes(passOnly)).toEqual([]);
  });
});

describe("renderDoctorText", () => {
  it("prints one line per check, in check order, with the fix appended when present", () => {
    const text = renderDoctorText(report);
    const lines = text.trimEnd().split("\n");
    expect(lines[0]).toContain("config");
    expect(lines[0]).not.toContain("fix:");
    const gateLine = lines.find((line) => line.includes("gate:"));
    expect(gateLine).toContain("fix: add the missing script");
  });

  it("ends with an ordered fix-first list matching orderedFixes", () => {
    const text = renderDoctorText(report);
    expect(text).toContain(
      "fix first:\n  1. ghostrail secrets-setup --write\n  2. claude setup-token\n  3. add the missing script",
    );
  });

  it("omits the fix-first section entirely when nothing needs fixing", () => {
    const clean: DoctorReport = {
      checks: [{ id: "config", label: "config", status: "pass", detail: "ok" }],
    };
    expect(renderDoctorText(clean)).not.toContain("fix first");
  });
});

describe("renderDoctorJson", () => {
  it("emits ok, checks, and fixes with ok false when any check failed", () => {
    const parsed = JSON.parse(renderDoctorJson(report)) as {
      ok: boolean;
      checks: unknown[];
      fixes: string[];
    };
    expect(parsed.ok).toBe(false);
    expect(parsed.checks).toHaveLength(report.checks.length);
    expect(parsed.fixes).toEqual(orderedFixes(report));
  });

  it("emits ok true when nothing failed", () => {
    const clean: DoctorReport = {
      checks: [{ id: "config", label: "config", status: "pass", detail: "ok" }],
    };
    const parsed = JSON.parse(renderDoctorJson(clean)) as { ok: boolean };
    expect(parsed.ok).toBe(true);
  });
});
