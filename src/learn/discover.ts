import { basename, extname } from "node:path";
import { spawnCollect } from "../backend/proc.js";
import { slugify } from "../loop/branch.js";
import { matchesGlob } from "../publish/path-guard.js";
import { type CommitMeta, buildEligibleDiff, findBaselinesByFile } from "./diff.js";

const GIT_NO_HOOKS = ["-c", "core.hooksPath=/dev/null"] as const;

/** One file's eligible human diff included in a learning candidate. */
export interface LearnFileDiff {
  path: string;
  baselineSha: string;
  latestSha: string;
  baselineBlob: string;
  mode: "clean" | "filtered";
  diff: string;
}

/** A grouped set of eligible human edits for one item/issue identifier. */
export interface LearnCandidate {
  identifier: string;
  branch: string;
  files: LearnFileDiff[];
  mergePrNumber?: number;
}

export interface DiscoverOptions {
  repoPath: string;
  /** Git ref to inspect (e.g. `"origin/main"` or `"main"`). */
  ref: string;
  lookbackDays: number;
  /** Target patterns the learn pass edits; excluded from being treated as source files. */
  targets: readonly string[];
  includePaths?: readonly string[];
  excludePaths?: readonly string[];
  branchPrefix: string;
  /** Optional `--once` substring filter matched against identifier or file path. */
  onlyFilter?: string;
}

const ITEM_TRAILER_RE = /^Ghostrail-Item:[ \t]*(\S+)[ \t]*$/im;
const SUBJECT_ID_RE = /\(([A-Za-z][A-Za-z0-9]*-[0-9]+)\)\s*$/;
const BASENAME_ID_RE = /([A-Za-z]+-[0-9]+)/;
const MERGE_PR_RE = /Merge pull request #(\d+)\b/;

/**
 * Resolve the item identifier for a baseline commit and file path.
 *
 * Priority: `Ghostrail-Item` trailer on the baseline commit, then trailing
 * `(<ID>)` in the baseline subject, then `([A-Za-z]+-[0-9]+)` in the file
 * basename, then a slug derived from the basename without extension.
 */
export function extractItemIdentifier(baseline: CommitMeta, filePath: string): string {
  const trailer = ITEM_TRAILER_RE.exec(baseline.body);
  if (trailer?.[1] !== undefined) return trailer[1];

  const subjectId = SUBJECT_ID_RE.exec(baseline.subject);
  if (subjectId?.[1] !== undefined) return subjectId[1];

  const base = basename(filePath);
  const baseMatch = BASENAME_ID_RE.exec(base);
  if (baseMatch?.[1] !== undefined) return baseMatch[1];

  const stem = base.slice(0, base.length - extname(base).length);
  const slug = slugify(stem, 60);
  return slug.length > 0 ? slug : "item";
}

function sanitizeBranchSegment(identifier: string): string {
  const cleaned = identifier
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/\.+/g, ".");
  return cleaned.length > 0 ? cleaned : "item";
}

function matchesAny(filePath: string, patterns: readonly string[] | undefined): boolean {
  if (patterns === undefined || patterns.length === 0) return false;
  return patterns.some((pattern) => matchesGlob(filePath, pattern));
}

async function runGit(repoPath: string, args: readonly string[]): Promise<string | undefined> {
  const result = await spawnCollect(["git", "-C", repoPath, ...GIT_NO_HOOKS, ...args]);
  if (result.exitCode !== 0 || result.timedOut) return undefined;
  return result.stdout;
}

async function listChangedFilesInLookback(
  repoPath: string,
  ref: string,
  lookbackDays: number,
): Promise<string[]> {
  const out = await runGit(repoPath, [
    "log",
    `--since=${lookbackDays} days ago`,
    "--no-renames",
    "--name-only",
    "-z",
    "--format=",
    ref,
  ]);
  if (out === undefined || out.length === 0) return [];
  const seen = new Set<string>();
  const paths: string[] = [];
  for (const raw of out.split("\0")) {
    const filePath = raw.replace(/^\r?\n+|\r?\n+$/g, "");
    if (filePath.length === 0 || seen.has(filePath)) continue;
    seen.add(filePath);
    paths.push(filePath);
  }
  paths.sort();
  return paths;
}

async function listExistingFilesAtRef(repoPath: string, ref: string): Promise<Set<string>> {
  const out = await runGit(repoPath, ["ls-tree", "-r", "-z", "--name-only", ref]);
  const files = new Set<string>();
  if (out === undefined || out.length === 0) return files;
  for (const filePath of out.split("\0")) {
    if (filePath.length > 0) files.add(filePath);
  }
  return files;
}

async function findMergePrNumber(
  repoPath: string,
  baselineSha: string,
  ref: string,
): Promise<number | undefined> {
  // Single ancestry-path walk from baselineSha..ref yields every strict
  // descendant of baselineSha that is an ancestor of ref. Because any parent P
  // of a commit M in this set is also an ancestor of ref, baselineSha is an
  // ancestor of P iff P is in {baselineSha} U ancestry-path, avoiding per-merge
  // `git merge-base --is-ancestor` subprocesses.
  const out = await runGit(repoPath, [
    "log",
    "--ancestry-path",
    "--reverse",
    "--format=%H%x1f%P%x1f%s",
    `${baselineSha}..${ref}`,
  ]);
  if (out === undefined || out.length === 0) return undefined;

  const descendants = new Set<string>([baselineSha]);
  const merges: Array<{ firstParent: string; secondParent: string; subject: string }> = [];

  for (const line of out.split(/\r?\n/)) {
    if (line.length === 0) continue;
    const parts = line.split("\x1f");
    const sha = (parts[0] ?? "").trim();
    if (sha.length === 0) continue;
    descendants.add(sha);

    const parents = (parts[1] ?? "").trim().split(/\s+/).filter(Boolean);
    const firstParent = parents[0];
    const secondParent = parents[1];
    if (firstParent !== undefined && secondParent !== undefined) {
      merges.push({ firstParent, secondParent, subject: parts[2] ?? "" });
    }
  }

  for (const merge of merges) {
    // Only accept a merge commit that actually brought `baselineSha` in via its
    // merged (second) parent rather than an unrelated later PR merged after a
    // fast-forward or rebase onto main.
    if (!descendants.has(merge.secondParent)) continue;
    if (descendants.has(merge.firstParent)) continue;

    const match = MERGE_PR_RE.exec(merge.subject);
    if (match?.[1] !== undefined) {
      const num = Number(match[1]);
      if (Number.isInteger(num) && num > 0) return num;
    }
  }
  return undefined;
}

/** True when `candidate` matches the optional `--once` substring filter. */
export function matchesOnlyFilter(candidate: LearnCandidate, filter: string | undefined): boolean {
  if (filter === undefined || filter.length === 0) return true;
  if (candidate.identifier === filter || candidate.identifier.includes(filter)) return true;
  return candidate.files.some(
    (f) => f.path === filter || f.path.includes(filter) || basename(f.path).includes(filter),
  );
}

/**
 * Scan merged history on `ref` within `lookbackDays` and return eligible
 * learning candidates grouped by item identifier.
 */
export async function discoverLearnCandidates(options: DiscoverOptions): Promise<LearnCandidate[]> {
  const changedPaths = await listChangedFilesInLookback(
    options.repoPath,
    options.ref,
    options.lookbackDays,
  );
  if (changedPaths.length === 0) return [];

  const filteredPaths: string[] = [];
  for (const filePath of changedPaths) {
    if (matchesAny(filePath, options.targets)) continue;
    if (matchesAny(filePath, options.excludePaths)) continue;
    if (
      options.includePaths !== undefined &&
      options.includePaths.length > 0 &&
      !matchesAny(filePath, options.includePaths)
    ) {
      continue;
    }
    filteredPaths.push(filePath);
  }
  if (filteredPaths.length === 0) return [];

  const existingFiles = await listExistingFilesAtRef(options.repoPath, options.ref);
  const candidatePaths = filteredPaths.filter((p) => existingFiles.has(p));
  if (candidatePaths.length === 0) return [];

  const baselinesByFile = await findBaselinesByFile(
    options.repoPath,
    options.ref,
    new Set(candidatePaths),
  );
  if (baselinesByFile.size === 0) return [];

  const grouped = new Map<string, LearnCandidate>();

  for (const filePath of candidatePaths) {
    const baseline = baselinesByFile.get(filePath);
    if (baseline === undefined) continue;

    const eligible = await buildEligibleDiff(options.repoPath, options.ref, filePath, baseline);
    if (eligible === undefined) continue;

    const baselineBlob = await runGit(options.repoPath, [
      "show",
      `${eligible.baselineSha}:${filePath}`,
    ]);
    if (baselineBlob === undefined) continue;

    const identifier = extractItemIdentifier(
      {
        sha: eligible.baselineSha,
        subject: eligible.baselineSubject,
        body: eligible.baselineBody,
      },
      filePath,
    );

    const fileDiff: LearnFileDiff = {
      path: filePath,
      baselineSha: eligible.baselineSha,
      latestSha: eligible.latestSha,
      baselineBlob,
      mode: eligible.mode,
      diff: eligible.diff,
    };

    const existing = grouped.get(identifier);
    if (existing !== undefined) {
      existing.files.push(fileDiff);
    } else {
      const mergePrNumber = await findMergePrNumber(
        options.repoPath,
        eligible.baselineSha,
        options.ref,
      );
      grouped.set(identifier, {
        identifier,
        branch: `${options.branchPrefix}/${sanitizeBranchSegment(identifier)}`,
        files: [fileDiff],
        ...(mergePrNumber === undefined ? {} : { mergePrNumber }),
      });
    }
  }

  const candidates = Array.from(grouped.values())
    .map((candidate) => ({
      ...candidate,
      files: [...candidate.files].sort((a, b) => a.path.localeCompare(b.path)),
    }))
    .filter((candidate) => matchesOnlyFilter(candidate, options.onlyFilter))
    .sort((a, b) => a.identifier.localeCompare(b.identifier));

  return candidates;
}
