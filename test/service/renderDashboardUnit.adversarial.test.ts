import { describe, expect, it } from "vitest";
import { renderDashboardUnit } from "../../src/service/unit.js";

/**
 * Spec: specs/unit-provenance-and-bind.spec.md, section `renderDashboardUnit`.
 *
 * Pinned promises under test:
 * - Environment line is written as `Environment=GHOSTRAIL_BOARD_TOKEN="<token>"`.
 * - The token never appears on the ExecStart line.
 * - Omitting the token omits the Environment line entirely (never an empty one).
 * - A blank / whitespace-only token counts as omitted.
 * - A non-blank token is written faithfully, not trimmed.
 * - The exec path is quoted in ExecStart.
 * - `--no-token` is written whenever allowNoToken is set and no usable token
 *   was given, full stop (renderer knows nothing about loopback).
 * - Layout is fixed: [Unit], [Service], [Install] in order; exact Description;
 *   RestartSec=10.
 *
 * Explicitly out of scope per spec, not tested here: a quote inside the exec
 * path.
 */

function findExecStartLine(unit: string): string {
  const line = unit.split("\n").find((l) => l.startsWith("ExecStart="));
  expect(line).toBeDefined();
  return line as string;
}

function sectionIndices(unit: string) {
  const unitIdx = unit.indexOf("[Unit]");
  const serviceIdx = unit.indexOf("[Service]");
  const installIdx = unit.indexOf("[Install]");
  return { unitIdx, serviceIdx, installIdx };
}

describe("renderDashboardUnit: Environment token line", () => {
  it("writes Environment=GHOSTRAIL_BOARD_TOKEN with the value quoted", () => {
    const unit = renderDashboardUnit("/opt/ghostrail/bin/ghostrail", 5051, "127.0.0.1", "mytoken");
    expect(unit).toMatch(/^Environment=GHOSTRAIL_BOARD_TOKEN="mytoken"$/m);
  });

  it("never places the token on the ExecStart line", () => {
    const unit = renderDashboardUnit(
      "/opt/ghostrail/bin/ghostrail",
      5051,
      "127.0.0.1",
      "s3cr3t-token",
    );
    const execLine = findExecStartLine(unit);
    expect(execLine.includes("s3cr3t-token")).toBe(false);
  });

  it("omits the Environment line entirely when no token is given", () => {
    const unit = renderDashboardUnit("/opt/ghostrail/bin/ghostrail", 5051, "127.0.0.1");
    expect(unit).not.toContain("Environment=");
  });

  it("omits the Environment line for an explicitly undefined token", () => {
    const unit = renderDashboardUnit("/opt/ghostrail/bin/ghostrail", 5051, "127.0.0.1", undefined);
    expect(unit).not.toContain("Environment=");
  });

  it("never writes an empty GHOSTRAIL_BOARD_TOKEN assignment", () => {
    const unit = renderDashboardUnit("/opt/ghostrail/bin/ghostrail", 5051, "127.0.0.1");
    expect(unit).not.toMatch(/GHOSTRAIL_BOARD_TOKEN=""/);
    expect(unit).not.toMatch(/GHOSTRAIL_BOARD_TOKEN=(?!")/);
  });

  it("treats an empty-string token as omitted", () => {
    const unit = renderDashboardUnit("/opt/ghostrail/bin/ghostrail", 5051, "127.0.0.1", "");
    expect(unit).not.toContain("Environment=");
  });

  it("treats a whitespace-only token as omitted", () => {
    const unit = renderDashboardUnit("/opt/ghostrail/bin/ghostrail", 5051, "127.0.0.1", "   \t  ");
    expect(unit).not.toContain("Environment=");
  });

  it("treats a single-space token as omitted", () => {
    const unit = renderDashboardUnit("/opt/ghostrail/bin/ghostrail", 5051, "127.0.0.1", " ");
    expect(unit).not.toContain("Environment=");
  });

  it("writes a non-blank token faithfully, preserving leading and trailing whitespace", () => {
    const token = "  padded-token  ";
    const unit = renderDashboardUnit("/opt/ghostrail/bin/ghostrail", 5051, "127.0.0.1", token);
    expect(unit).toContain('Environment=GHOSTRAIL_BOARD_TOKEN="  padded-token  "');
  });

  it("does not trim a token with only trailing whitespace", () => {
    const token = "abc   ";
    const unit = renderDashboardUnit("/opt/ghostrail/bin/ghostrail", 5051, "127.0.0.1", token);
    expect(unit).toContain('Environment=GHOSTRAIL_BOARD_TOKEN="abc   "');
  });

  it("does not trim a token with only leading whitespace", () => {
    const token = "   abc";
    const unit = renderDashboardUnit("/opt/ghostrail/bin/ghostrail", 5051, "127.0.0.1", token);
    expect(unit).toContain('Environment=GHOSTRAIL_BOARD_TOKEN="   abc"');
  });

  it("writes a token containing internal spaces verbatim", () => {
    const token = "has internal spaces";
    const unit = renderDashboardUnit("/opt/ghostrail/bin/ghostrail", 5051, "127.0.0.1", token);
    expect(unit).toContain('Environment=GHOSTRAIL_BOARD_TOKEN="has internal spaces"');
  });

  it("doubles % in the token so systemd does not expand specifiers like %h or %u", () => {
    const token = "sec%hret%u100%%";
    const unit = renderDashboardUnit("/opt/ghostrail/bin/ghostrail", 5051, "127.0.0.1", token);
    expect(unit).toContain('Environment=GHOSTRAIL_BOARD_TOKEN="sec%%hret%%u100%%%%"');
  });
});

describe("renderDashboardUnit: ExecStart quoting", () => {
  it("quotes the exec path", () => {
    const unit = renderDashboardUnit("/opt/ghostrail/bin/ghostrail", 5051, "127.0.0.1");
    const execLine = findExecStartLine(unit);
    expect(execLine).toContain('"/opt/ghostrail/bin/ghostrail"');
  });

  it("quotes an exec path that contains a space", () => {
    const unit = renderDashboardUnit("/opt/ghost rail/bin/ghostrail", 5051, "127.0.0.1");
    const execLine = findExecStartLine(unit);
    expect(execLine).toContain('"/opt/ghost rail/bin/ghostrail"');
  });
});

describe("renderDashboardUnit: fixed layout", () => {
  it("orders sections [Unit], [Service], [Install]", () => {
    const unit = renderDashboardUnit("/opt/ghostrail/bin/ghostrail", 5051, "127.0.0.1");
    const { unitIdx, serviceIdx, installIdx } = sectionIndices(unit);
    expect(unitIdx).toBeGreaterThanOrEqual(0);
    expect(serviceIdx).toBeGreaterThan(unitIdx);
    expect(installIdx).toBeGreaterThan(serviceIdx);
  });

  it("writes the exact Description", () => {
    const unit = renderDashboardUnit("/opt/ghostrail/bin/ghostrail", 5051, "127.0.0.1");
    expect(unit).toMatch(/^Description=ghostrail dashboard \(all ghostrails\)$/m);
  });

  it("writes RestartSec=10 inside the [Service] section", () => {
    const unit = renderDashboardUnit("/opt/ghostrail/bin/ghostrail", 5051, "127.0.0.1");
    expect(unit).toMatch(/^RestartSec=10$/m);
    const { serviceIdx, installIdx } = sectionIndices(unit);
    const restartIdx = unit.indexOf("RestartSec=10");
    expect(restartIdx).toBeGreaterThan(serviceIdx);
    if (installIdx >= 0) {
      expect(restartIdx).toBeLessThan(installIdx);
    }
  });
});

describe("renderDashboardUnit: --no-token", () => {
  it("writes --no-token when allowNoToken is set and no token is given", () => {
    const unit = renderDashboardUnit(
      "/opt/ghostrail/bin/ghostrail",
      5051,
      "0.0.0.0",
      undefined,
      true,
    );
    expect(unit).toContain("--no-token");
  });

  it("writes --no-token when allowNoToken is set and the token is blank", () => {
    const unit = renderDashboardUnit("/opt/ghostrail/bin/ghostrail", 5051, "0.0.0.0", "   ", true);
    expect(unit).toContain("--no-token");
  });

  it("does not write --no-token when allowNoToken is unset and no token is given", () => {
    const unit = renderDashboardUnit(
      "/opt/ghostrail/bin/ghostrail",
      5051,
      "0.0.0.0",
      undefined,
      false,
    );
    expect(unit).not.toContain("--no-token");
  });

  it("does not write --no-token when allowNoToken is omitted entirely", () => {
    const unit = renderDashboardUnit("/opt/ghostrail/bin/ghostrail", 5051, "0.0.0.0");
    expect(unit).not.toContain("--no-token");
  });

  it("does not write --no-token when a usable token is given, even if allowNoToken is set (token wins)", () => {
    const unit = renderDashboardUnit(
      "/opt/ghostrail/bin/ghostrail",
      5051,
      "0.0.0.0",
      "real-token",
      true,
    );
    expect(unit).not.toContain("--no-token");
    expect(unit).toContain('Environment=GHOSTRAIL_BOARD_TOKEN="real-token"');
  });

  it("--no-token is unaffected by the bind value: the renderer knows nothing about loopback", () => {
    const loopback = renderDashboardUnit(
      "/opt/ghostrail/bin/ghostrail",
      5051,
      "127.0.0.1",
      undefined,
      true,
    );
    const nonLoopback = renderDashboardUnit(
      "/opt/ghostrail/bin/ghostrail",
      5051,
      "0.0.0.0",
      undefined,
      true,
    );
    expect(loopback).toContain("--no-token");
    expect(nonLoopback).toContain("--no-token");
  });
});
