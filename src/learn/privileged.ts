import { posix } from "node:path";
import { parse as parseToml } from "smol-toml";
import { matchesGlob } from "../publish/path-guard.js";

/** Config tables in `ghostrail.toml` that control verification, budgets, isolation, or publishing. */
export const PRIVILEGED_CONFIG_SECTIONS = ["gate", "guardrails", "backend", "output"] as const;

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

/**
 * Inspect staged changes for modifications to privileged factory controls:
 * `[gate]`, `[guardrails]`, `[backend]`, or `[output]` in any `ghostrail.toml`,
 * confinement/gating keys inside `[learn]` (`targets`, `run_gate`,
 * `include_paths`, `exclude_paths`, `prompt`), unparseable `ghostrail.toml`
 * (fail-closed), or CI workflows under `.github/workflows/`.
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

    const beforeLearn = baseTable?.learn;
    const afterLearn = stagedTable?.learn;
    if (!deepEqual(beforeLearn, afterLearn)) {
      const beforeRec = isPlainRecord(beforeLearn) ? beforeLearn : undefined;
      const afterRec = isPlainRecord(afterLearn) ? afterLearn : undefined;
      if (
        (beforeLearn !== undefined && beforeRec === undefined) ||
        (afterLearn !== undefined && afterRec === undefined)
      ) {
        flagged.push(`${filePath} ([learn])`);
      } else {
        for (const key of PRIVILEGED_LEARN_KEYS) {
          if (!deepEqual(beforeRec?.[key], afterRec?.[key])) {
            flagged.push(`${filePath} ([learn].${key})`);
          }
        }
      }
    }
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
    "> **Privileged factory controls modified.** This learn proposal changes verification, budget, isolation, output, learn confinement, or CI configuration. Review every line carefully before merging:",
    items,
  ].join("\n");
}
