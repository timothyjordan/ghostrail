import { spawnCollect } from "../backend/proc.js";

const GIT_NO_HOOKS = ["-c", "core.hooksPath=/dev/null"] as const;

/** Minimal metadata for one git commit used during learn diff classification. */
export interface CommitMeta {
  sha: string;
  subject: string;
  body: string;
}

/** Extracted diff between an AI baseline commit and the latest human-eligible commit. */
export interface EligibleDiffResult {
  baselineSha: string;
  latestSha: string;
  mode: "clean" | "filtered";
  diff: string;
  baselineSubject: string;
  baselineBody: string;
}

const BASELINE_PASS_RE = /^Ghostrail-Pass:[ \t]*run[ \t]*$/im;
const OTHER_GHOSTRAIL_PASS_RE = /^Ghostrail-Pass:[ \t]*(?!run[ \t]*$)\S+/im;
const AUTOMATED_SOURCE_RE = /^Feedback-Source:[ \t]*automated[ \t]*$/im;
const HUMAN_SOURCE_RE = /^Feedback-Source:[ \t]*human-comment[ \t]*$/im;
const AUTOMATED_REVIEW_RE = /^Automated-Review:[ \t]*true[ \t]*$/im;
const ROBOREV_RE = /roborev/i;
const TRAILER_LINE_RE = /^[A-Za-z][A-Za-z0-9-]*:[ \t]*.*$/;
const TRAILER_CONT_RE = /^[ \t]+\S/;
const SQUASH_BODY_RE = /^(?:\* |Squashed commit of the following:)/m;

const LEGACY_IMPROVE_SUBJECT_RE = /^Improve .+ instructions from /;

const EXCLUDED_SUBJECT_PREFIXES = ["Draft:", "Lint fix:", "learn:", "respond: fix CI"] as const;

/**
 * Extract the final blank-line-separated paragraph of a commit body when every
 * non-empty line in that paragraph is a git trailer (or folded continuation).
 */
function extractFinalTrailerBlock(body: string): string | undefined {
  const trimmed = body.trim();
  if (trimmed.length === 0) return undefined;
  const paragraphs = trimmed.split(/\r?\n[ \t]*\r?\n/);
  const last = paragraphs[paragraphs.length - 1];
  if (last === undefined || last.length === 0) return undefined;
  const lines = last.split(/\r?\n/).filter((line) => line.length > 0);
  if (lines.length === 0) return undefined;
  let sawTrailer = false;
  for (const line of lines) {
    if (TRAILER_LINE_RE.test(line)) {
      sawTrailer = true;
      continue;
    }
    if (sawTrailer && TRAILER_CONT_RE.test(line)) {
      continue;
    }
    return undefined;
  }
  return sawTrailer ? last : undefined;
}

/**
 * True when `meta` is a pure AI-authored initial baseline commit
 * (`Ghostrail-Pass: run` in the final trailer paragraph, or legacy `Draft:`).
 * Rejects multi-commit squash merges that mix run commits with human edits or
 * respond/learn passes.
 */
export function isBaselineCommit(meta: CommitMeta): boolean {
  if (OTHER_GHOSTRAIL_PASS_RE.test(meta.body)) return false;
  if (SQUASH_BODY_RE.test(meta.body)) return false;
  const trailerBlock = extractFinalTrailerBlock(meta.body);
  if (trailerBlock !== undefined && BASELINE_PASS_RE.test(trailerBlock)) return true;
  return meta.subject.startsWith("Draft:");
}

const ANY_GHOSTRAIL_PASS_RE = /^Ghostrail-Pass:[ \t]*(\S+)[ \t]*$/gim;

/**
 * True when `meta` is a genuine human hand-edit or human-comment feedback
 * revision eligible to learn from.
 *
 * Excludes AI baselines, learn commits, release commits, other factory passes,
 * lint fixes, automated green-gate CI/review fixes, roborev mentions, and
 * legacy untagged feedback revisions.
 */
export function isEligibleHumanCommit(meta: CommitMeta): boolean {
  if (AUTOMATED_SOURCE_RE.test(meta.body)) return false;
  if (AUTOMATED_REVIEW_RE.test(meta.body)) return false;

  // Reject any Ghostrail-Pass trailer other than a human-comment respond pass
  // (excludes run, learn, release, triage, and untagged respond commits).
  let sawRespondPass = false;
  for (const match of meta.body.matchAll(ANY_GHOSTRAIL_PASS_RE)) {
    const pass = (match[1] ?? "").toLowerCase();
    if (pass === "respond") {
      sawRespondPass = true;
    } else {
      return false;
    }
  }
  if (sawRespondPass && !HUMAN_SOURCE_RE.test(meta.body)) {
    return false;
  }

  for (const prefix of EXCLUDED_SUBJECT_PREFIXES) {
    if (meta.subject.startsWith(prefix)) return false;
  }
  if (LEGACY_IMPROVE_SUBJECT_RE.test(meta.subject)) {
    return false;
  }

  if (ROBOREV_RE.test(meta.subject) || ROBOREV_RE.test(meta.body)) {
    return false;
  }

  if (meta.subject.startsWith("Revise report from feedback") && !HUMAN_SOURCE_RE.test(meta.body)) {
    return false;
  }

  return true;
}

async function runGit(repoPath: string, args: readonly string[]): Promise<string | undefined> {
  const result = await spawnCollect(["git", "-C", repoPath, ...GIT_NO_HOOKS, ...args]);
  if (result.exitCode !== 0 || result.timedOut) return undefined;
  return result.stdout;
}

function parseCommitRecords(raw: string): CommitMeta[] {
  const commits: CommitMeta[] = [];
  for (const record of raw.split("\x1e")) {
    const trimmed = record.replace(/^\r?\n/, "");
    if (trimmed.length === 0) continue;
    const parts = trimmed.split("\x1f");
    const sha = parts[0]?.trim() ?? "";
    const subject = (parts[1] ?? "").trim();
    const body = (parts[2] ?? "").trim();
    if (sha.length === 0) continue;
    commits.push({ sha, subject, body });
  }
  return commits;
}

const BASELINE_GIT_GREP_ARGS = [
  "--no-merges",
  "--no-renames",
  "-i",
  "--extended-regexp",
  "--grep=^Ghostrail-Pass:[[:space:]]*run[[:space:]]*$",
  "--grep=^Draft:",
] as const;

/**
 * Find the most recent non-merge AI baseline commit touching `filePath`
 * reachable from `ref`, or undefined when none exists.
 */
export async function findBaselineCommit(
  repoPath: string,
  ref: string,
  filePath: string,
): Promise<CommitMeta | undefined> {
  const out = await runGit(repoPath, [
    "log",
    "--full-history",
    ...BASELINE_GIT_GREP_ARGS,
    "--format=%H%x1f%s%x1f%b%x1e",
    ref,
    "--",
    filePath,
  ]);
  if (out === undefined) return undefined;
  for (const commit of parseCommitRecords(out)) {
    if (isBaselineCommit(commit)) return commit;
  }
  return undefined;
}

/**
 * Resolve the most recent AI baseline commit for every file in `targetPaths`
 * using a single git log scan instead of one full-history `git log` per file.
 */
export async function findBaselinesByFile(
  repoPath: string,
  ref: string,
  targetPaths: ReadonlySet<string>,
): Promise<Map<string, CommitMeta>> {
  const baselines = new Map<string, CommitMeta>();
  if (targetPaths.size === 0) return baselines;

  const out = await runGit(repoPath, [
    "log",
    ...BASELINE_GIT_GREP_ARGS,
    "--name-only",
    "-z",
    "--format=%x1e%H%x1f%s%x1f%b%x1f",
    ref,
  ]);
  if (out === undefined || out.length === 0) return baselines;

  for (const record of out.split("\x1e")) {
    if (record.length === 0) continue;
    const parts = record.split("\x1f");
    const sha = (parts[0] ?? "").trim();
    const subject = (parts[1] ?? "").trim();
    const body = (parts[2] ?? "").trim();
    const filesRaw = parts[3] ?? "";
    if (sha.length === 0) continue;

    const commit: CommitMeta = { sha, subject, body };
    if (!isBaselineCommit(commit)) continue;

    const paths = filesRaw
      .replace(/^\0?\r?\n?/, "")
      .split("\0")
      .filter((p) => p.length > 0);
    for (const filePath of paths) {
      if (targetPaths.has(filePath) && !baselines.has(filePath)) {
        baselines.set(filePath, commit);
      }
    }
    if (baselines.size >= targetPaths.size) break;
  }

  return baselines;
}

const MYERS_DIFF_ARGS = [
  "-c",
  "diff.algorithm=myers",
  "diff",
  "--full-index",
  "--no-color",
  "--no-ext-diff",
  "--src-prefix=a/",
  "--dst-prefix=b/",
  "-U3",
] as const;

/**
 * Extract the eligible human diff for `filePath` reachable from `ref`.
 *
 * Returns undefined if there is no AI baseline commit or no eligible human
 * commit after it. When automated commits intervene between the baseline and
 * the latest human edit, concatenates per-commit patches of eligible commits
 * only (`mode: "filtered"`) so automated rewrites never leak into the diff.
 */
export async function buildEligibleDiff(
  repoPath: string,
  ref: string,
  filePath: string,
  knownBaseline?: CommitMeta,
): Promise<EligibleDiffResult | undefined> {
  const baseline = knownBaseline ?? (await findBaselineCommit(repoPath, ref, filePath));
  if (baseline === undefined) return undefined;

  const rangeOut = await runGit(repoPath, [
    "log",
    "--full-history",
    "--no-merges",
    "--ancestry-path",
    "--reverse",
    "--format=%H%x1f%s%x1f%b%x1e",
    `${baseline.sha}..${ref}`,
    "--",
    filePath,
  ]);
  if (rangeOut === undefined) return undefined;

  const afterBaseline = parseCommitRecords(rangeOut);
  let lastEligibleIndex = -1;
  for (let i = afterBaseline.length - 1; i >= 0; i--) {
    const commit = afterBaseline[i];
    if (commit !== undefined && isEligibleHumanCommit(commit)) {
      lastEligibleIndex = i;
      break;
    }
  }
  if (lastEligibleIndex === -1) return undefined;

  const window = afterBaseline.slice(0, lastEligibleIndex + 1);
  const latest = window[window.length - 1];
  if (latest === undefined) return undefined;

  const eligibleCommits: CommitMeta[] = [];
  const windowShas = new Set<string>();
  let useFiltered = false;
  for (const commit of window) {
    windowShas.add(commit.sha);
    if (isEligibleHumanCommit(commit)) {
      eligibleCommits.push(commit);
    } else {
      useFiltered = true;
    }
  }

  // Only use clean two-endpoint `git diff baseline..latest` when the set of
  // commits touching `filePath` in `baseline..latest` equals `windowShas`
  // (every commit in `baseline..latest` is on the ancestry path AND every
  // window commit is an ancestor of `latest`). Otherwise switch to `filtered`
  // per-commit patches so parallel edits neither leak in nor get dropped.
  if (!useFiltered) {
    const allTouchingOut = await runGit(repoPath, [
      "log",
      "--full-history",
      "--no-merges",
      "--format=%H",
      `${baseline.sha}..${latest.sha}`,
      "--",
      filePath,
    ]);
    if (allTouchingOut === undefined) {
      useFiltered = true;
    } else {
      const allTouchingShas = new Set<string>();
      for (const line of allTouchingOut.split(/\r?\n/)) {
        const sha = line.trim();
        if (sha.length === 0) continue;
        if (!windowShas.has(sha)) {
          useFiltered = true;
          break;
        }
        allTouchingShas.add(sha);
      }
      if (!useFiltered && allTouchingShas.size !== windowShas.size) {
        useFiltered = true;
      }
    }
  }

  let diff = "";
  if (!useFiltered) {
    diff =
      (await runGit(repoPath, [
        ...MYERS_DIFF_ARGS,
        `${baseline.sha}..${latest.sha}`,
        "--",
        filePath,
      ])) ?? "";
  } else {
    const chunks: string[] = [];
    for (const commit of eligibleCommits) {
      const patch = await runGit(repoPath, [
        ...MYERS_DIFF_ARGS,
        `${commit.sha}^..${commit.sha}`,
        "--",
        filePath,
      ]);
      if (patch !== undefined && patch.length > 0) {
        chunks.push(patch);
      }
    }
    diff = chunks.join("");
  }

  return {
    baselineSha: baseline.sha,
    latestSha: latest.sha,
    mode: useFiltered ? "filtered" : "clean",
    diff,
    baselineSubject: baseline.subject,
    baselineBody: baseline.body,
  };
}
