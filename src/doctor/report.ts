import type { DoctorCheck, DoctorReport } from "./types.js";

export function hasFailure(report: DoctorReport): boolean {
  return report.checks.some((check) => check.status === "fail");
}

/**
 * Every check's fix, most blocking first: every `fail` check's fix in check
 * order, then every `warn` check's fix in check order. A check with no `fix`
 * (typically a `pass`) contributes nothing.
 */
export function orderedFixes(report: DoctorReport): string[] {
  const byStatus = (status: DoctorCheck["status"]) =>
    report.checks
      .filter((check) => check.status === status && check.fix !== undefined)
      .map((check) => check.fix as string);
  return [...byStatus("fail"), ...byStatus("warn")];
}

function renderLine(check: DoctorCheck): string {
  const base = `${check.status.padEnd(4)}  ${check.label}: ${check.detail}`;
  return check.fix === undefined ? base : `${base} — fix: ${check.fix}`;
}

/** One line per check, then an ordered "fix this first" list. */
export function renderDoctorText(report: DoctorReport): string {
  const lines = report.checks.map(renderLine).join("\n");
  const fixes = orderedFixes(report);
  if (fixes.length === 0) return `${lines}\n`;
  const fixLines = fixes.map((fix, index) => `  ${index + 1}. ${fix}`).join("\n");
  return `${lines}\n\nfix first:\n${fixLines}\n`;
}

/** Machine-readable form, for a wrapper or the board to render. */
export function renderDoctorJson(report: DoctorReport): string {
  return `${JSON.stringify(
    { ok: !hasFailure(report), checks: report.checks, fixes: orderedFixes(report) },
    null,
    2,
  )}\n`;
}
