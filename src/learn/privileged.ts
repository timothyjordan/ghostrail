import { posix } from "node:path";
import { parse as parseToml } from "smol-toml";
import { matchesGlob } from "../publish/path-guard.js";

/** Config tables in `ghostrail.toml` that control verification, budgets, isolation, or publishing. */
export const PRIVILEGED_CONFIG_SECTIONS = ["gate", "guardrails", "backend", "output"] as const;

/** Keys inside `[agent]` that control connector execution and tool permissions. */
export const PRIVILEGED_AGENT_KEYS = [
  "kind",
  "allowed_tools",
  "disallowed_tools",
  "binary",
  "extra_args",
] as const;

/** Keys inside `[learn]` that control target confinement, prompt instructions, or gate enforcement. */
export const PRIVILEGED_LEARN_KEYS = [
  "targets",
  "run_gate",
  "include_paths",
  "exclude_paths",
  "prompt",
] as const;

export interface DetectPrivilegedOptions {
  changedPaths: readonly string[];
  readBaseFile: (filePath: string) => Promise<string | undefined>;
  readStagedFile: (filePath: string) => Promise<string | undefined>;
}

function normalizePosix(filePath: string): string {
  return filePath.replaceAll("\\", "/").replace(/^(?:\.\/|\/)+/, "");
}

function isGhostrailConfigPath(filePath: string): boolean {
  const norm = normalizePosix(filePath);
  return posix.basename(norm) === "ghostrail.toml";
}

function isCiWorkflowPath(filePath: string): boolean {
  const norm = normalizePosix(filePath);
  return matchesGlob(norm, ".github/workflows/**");
}

function canonicalValue(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (value instanceof Date) return { __date: value.toISOString() };
  if (typeof value === "bigint") return { __bigint: value.toString() };
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = canonicalValue((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(canonicalValue(a)) === JSON.stringify(canonicalValue(b));
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseTableSafe(
  content: string | undefined,
): Record<string, unknown> | undefined | "error" {
  if (content === undefined) return undefined;
  try {
    const parsed = parseToml(content);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return "error";
    }
    return parsed as Record<string, unknown>;
  } catch {
    return "error";
  }
}

function checkPrivilegedSubkeys(
  flagged: string[],
  filePath: string,
  sectionName: string,
  beforeSection: unknown,
  afterSection: unknown,
  keys: readonly string[],
): void {
  if (deepEqual(beforeSection, afterSection)) return;
  const beforeRec = isPlainRecord(beforeSection) ? beforeSection : undefined;
  const afterRec = isPlainRecord(afterSection) ? afterSection : undefined;
  if (
    (beforeSection !== undefined && beforeRec === undefined) ||
    (afterSection !== undefined && afterRec === undefined)
  ) {
    flagged.push(`${filePath} ([${sectionName}])`);
    return;
  }
  for (const key of keys) {
    if (!deepEqual(beforeRec?.[key], afterRec?.[key])) {
      flagged.push(`${filePath} ([${sectionName}].${key})`);
    }
  }
}

/**
 * Inspect staged changes for modifications to privileged factory controls:
 * `[gate]`, `[guardrails]`, `[backend]`, or `[output]` in any `ghostrail.toml`,
 * execution/permission keys inside `[agent]`, confinement/gating keys inside
 * `[learn]`, unparseable `ghostrail.toml` (fail-closed), or CI workflows under
 * `.github/workflows/`.
 */
export async function detectPrivilegedChanges(options: DetectPrivilegedOptions): Promise<string[]> {
  const flagged: string[] = [];

  for (const rawPath of options.changedPaths) {
    const filePath = normalizePosix(rawPath);
    if (isCiWorkflowPath(filePath)) {
      flagged.push(`${filePath} (CI workflow)`);
      continue;
    }
    if (!isGhostrailConfigPath(filePath)) continue;

    const [baseRaw, stagedRaw] = await Promise.all([
      options.readBaseFile(filePath),
      options.readStagedFile(filePath),
    ]);
    const baseTable = parseTableSafe(baseRaw);
    const stagedTable = parseTableSafe(stagedRaw);

    if (stagedTable === "error") {
      flagged.push(`${filePath} (unparseable config)`);
      continue;
    }
    if (baseTable === "error") {
      flagged.push(`${filePath} (unparseable base config)`);
      continue;
    }

    for (const section of PRIVILEGED_CONFIG_SECTIONS) {
      const before = baseTable?.[section];
      const after = stagedTable?.[section];
      if (!deepEqual(before, after)) {
        flagged.push(`${filePath} ([${section}])`);
      }
    }

    checkPrivilegedSubkeys(
      flagged,
      filePath,
      "agent",
      baseTable?.agent,
      stagedTable?.agent,
      PRIVILEGED_AGENT_KEYS,
    );
    checkPrivilegedSubkeys(
      flagged,
      filePath,
      "learn",
      baseTable?.learn,
      stagedTable?.learn,
      PRIVILEGED_LEARN_KEYS,
    );
  }

  return flagged;
}

/**
 * Render a prominent GitHub warning alert for PR bodies when privileged blocks
 * were modified, or an empty string when `flagged` is empty.
 */
export function formatPrivilegedWarningBanner(flagged: readonly string[]): string {
  if (flagged.length === 0) return "";
  const items = flagged.map((item) => `> - \`${item}\``).join("\n");
  return [
    "> [!WARNING]",
    "> **Privileged factory controls modified.** This learn proposal changes verification, budget, isolation, output, agent tool/execution permissions, learn confinement, or CI configuration. Review every line carefully before merging:",
    items,
  ].join("\n");
}
