import type { Comment, WorkItem } from "./ports.js";

/** A parsed recurrence: how often a recurring item should be re-run. */
export interface Recurrence {
  /** Human-readable label for logs and tracker comments, e.g. "weekly" or "every-3d". */
  label: string;
  intervalMs: number;
}

const CANNED_INTERVALS_MS: Record<string, number> = {
  daily: 24 * 3_600_000,
  weekly: 7 * 24 * 3_600_000,
  monthly: 30 * 24 * 3_600_000,
};

const UNIT_MS: Record<string, number> = {
  h: 3_600_000,
  d: 24 * 3_600_000,
  w: 7 * 24 * 3_600_000,
};

/** Maximum allowed recurrence interval (100 years), keeping `Date` math safe from overflow. */
export const MAX_RECURRENCE_INTERVAL_MS = 100 * 365 * 24 * 3_600_000;

/** Maximum finite timestamp supported by JavaScript `Date` (`±8.64e15` ms). */
const MAX_DATE_MS = 8_640_000_000_000_000;

// #daily, #weekly, #monthly, or #every-<n><h|d|w> (e.g. #every-3d), case
// insensitive. The trailing \b keeps "#dailymeeting" from matching "#daily".
const RECURRENCE_TAG = /#(daily|weekly|monthly|every-(\d+)(h|d|w))\b/i;

/** The title and description text a recurrence tag is looked for in. */
export function issueText(item: Pick<WorkItem, "title" | "description">): string {
  return `${item.title}\n${item.description ?? ""}`;
}

/**
 * Find a recurrence hashtag anywhere in `text` and parse it into an interval.
 * Returns undefined when no recurrence tag is present, or an `every-<n><unit>`
 * tag whose amount is not a positive integer.
 */
export function parseRecurrence(text: string): Recurrence | undefined {
  const match = RECURRENCE_TAG.exec(text);
  if (match === null) return undefined;

  const canned = match[1]?.toLowerCase();
  if (canned !== undefined && canned in CANNED_INTERVALS_MS) {
    return { label: canned, intervalMs: CANNED_INTERVALS_MS[canned] as number };
  }

  const amount = Number(match[2]);
  const unit = match[3]?.toLowerCase();
  if (!Number.isSafeInteger(amount) || amount <= 0 || unit === undefined) return undefined;
  const intervalMs = amount * (UNIT_MS[unit] as number);
  if (
    !Number.isSafeInteger(intervalMs) ||
    intervalMs <= 0 ||
    intervalMs > MAX_RECURRENCE_INTERVAL_MS
  ) {
    return undefined;
  }
  return { label: `every-${amount}${unit}`, intervalMs };
}

/**
 * The branch tag for the cycle a recurring item is currently in, derived from
 * the "next eligible" timestamp that made it due, as `YYYYMMDD-HHMM`.
 *
 * A new timestamp is only recorded on a `done` outcome, so this is stable for
 * a whole cycle: every attempt at that cycle, retries included, builds the
 * same branch and keeps the publisher's force-push recovery. The next cycle
 * carries a later timestamp and so gets a branch of its own, which is what
 * stops it colliding with the PR the previous cycle left open (TJ-1689).
 *
 * Minute resolution is enough to keep two cycles apart: the shortest interval
 * a tag can ask for is an hour.
 */
export function cycleTag(scheduledAt: Date): string {
  const iso = scheduledAt.toISOString();
  return `${iso.slice(0, 10).replace(/-/g, "")}-${iso.slice(11, 16).replace(":", "")}`;
}

/** Deterministic cycle key for a recurring item's first cycle before any recur marker exists. */
export const INITIAL_CYCLE_KEY = "initial";

/**
 * Stable identifier for the cycle a recurring item is currently executing.
 * Uses `INITIAL_CYCLE_KEY` on Cycle 1 and `cycleTag(scheduledAt)` on Cycle 2+,
 * so retries and crash recoveries within one cycle always resolve the same key.
 */
export function cycleKey(scheduledAt: Date | undefined): string {
  return scheduledAt === undefined ? INITIAL_CYCLE_KEY : cycleTag(scheduledAt);
}

const CYCLE_MARKER_RE = /<!-- ghostrail:cycle key=([^ >]+) -->/;

/** Hidden marker embedded in a cycle child sub-issue's description for idempotent lookup. */
export function cycleMarker(key: string): string {
  return `<!-- ghostrail:cycle key=${key} -->`;
}

/** Recover the cycle key from a child sub-issue's description, or undefined when absent. */
export function parseCycleKey(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  return CYCLE_MARKER_RE.exec(text)?.[1];
}

/** True when `item` is a factory-spawned recurring cycle child sub-issue. */
export function isCycleChild(item: Pick<WorkItem, "title" | "description">): boolean {
  return parseCycleKey(item.description) !== undefined;
}

const RECURRENCE_TAG_GLOBAL = /#(daily|weekly|monthly|every-(\d+)(h|d|w))\b/gi;

/**
 * Remove every valid recurrence hashtag (`#daily`, `#weekly`, `#monthly`,
 * `#every-<n><h|d|w>`) from `text`, leaving invalid or longer tokens untouched.
 * Collapses redundant horizontal whitespace only on lines that had a tag
 * removed so markdown indentation on untouched lines stays intact.
 */
export function stripRecurrenceTags(text: string): string {
  const lines = text.split("\n");
  let changed = false;
  const cleaned = lines.map((line) => {
    let lineChanged = false;
    const replaced = line.replace(RECURRENCE_TAG_GLOBAL, (match) => {
      if (parseRecurrence(match) === undefined) return match;
      lineChanged = true;
      changed = true;
      return "";
    });
    if (!lineChanged) return line;
    return replaced.replace(/[ \t]{2,}/g, " ").trim();
  });
  if (!changed) return text.trim();
  return cleaned
    .join("\n")
    .replace(/^\n+|\n+$/g, "")
    .replace(/\n{3,}/g, "\n\n");
}

const FALLBACK_CHILD_TITLE = "Recurring task";

/** Build the child sub-issue title: recurrence tags stripped, plus UTC date suffix. */
export function formatCycleChildTitle(parentTitle: string, now: Date): string {
  const stripped = stripRecurrenceTags(parentTitle);
  const base = stripped.length > 0 ? stripped : FALLBACK_CHILD_TITLE;
  return `${base} (${now.toISOString().slice(0, 10)})`;
}

/**
 * Build the child sub-issue description: parent's recurrence-stripped
 * description (when non-empty) followed by the hidden cycle marker.
 */
export function formatCycleChildDescription(
  parentDescription: string | undefined,
  key: string,
): string {
  const stripped =
    parentDescription === undefined ? "" : stripRecurrenceTags(parentDescription);
  const marker = cycleMarker(key);
  return stripped.length > 0 ? `${stripped}\n\n${marker}` : marker;
}

/** The timestamp a recurring item next becomes eligible, `interval` after `from`, clamped to valid Date bounds. */
export function nextDueAt(recurrence: Recurrence, from: Date): Date {
  const raw = from.getTime() + recurrence.intervalMs;
  const clamped = Number.isFinite(raw)
    ? Math.min(Math.max(raw, -MAX_DATE_MS), MAX_DATE_MS)
    : MAX_DATE_MS;
  return new Date(clamped);
}

/** Whether an item scheduled for `scheduledAt` is due to run as of `now`. Undefined means "never scheduled", i.e. due. */
export function isDue(scheduledAt: Date | undefined, now: Date): boolean {
  return scheduledAt === undefined || now.getTime() >= scheduledAt.getTime();
}

const RECUR_MARKER_RE = /<!-- ghostrail:recur next=([^ >]+) -->/;

/** The hidden marker embedding a recurring item's next-eligible timestamp in a comment. */
export function recurrenceMarker(scheduledAt: Date): string {
  return `<!-- ghostrail:recur next=${scheduledAt.toISOString()} -->`;
}

/** The tracker comment body recording that a recurring item ran and when it is next due. */
export function recurrenceComment(
  recurrence: Recurrence,
  scheduledAt: Date,
  childId?: string,
): string {
  const cycleNote = childId === undefined ? "" : ` (cycle issue ${childId})`;
  return `Recurring item (${recurrence.label}): done for now${cycleNote}, next eligible around ${scheduledAt.toISOString()}.\n\n${recurrenceMarker(scheduledAt)}`;
}

/**
 * The most recent "next eligible" timestamp recorded across `comments`, or
 * undefined if none carry the marker (or none parse as a valid date).
 * When `trustedAuthors` is provided, comments whose immutable `authorId`
 * (falling back to `author` only when `authorId` is absent, matched
 * case-insensitively) is not in the set are ignored.
 */
export function lastScheduledAt(
  comments: readonly Comment[],
  trustedAuthors?: ReadonlySet<string>,
): Date | undefined {
  const allowed =
    trustedAuthors === undefined
      ? undefined
      : new Set([...trustedAuthors].map((author) => author.toLowerCase()));
  let latest: Date | undefined;
  for (const comment of comments) {
    const identity = (comment.authorId ?? comment.author).toLowerCase();
    if (allowed !== undefined && !allowed.has(identity)) continue;
    const match = RECUR_MARKER_RE.exec(comment.body);
    if (match === null) continue;
    const iso = match[1];
    if (iso === undefined) continue;
    const parsed = new Date(iso);
    if (Number.isNaN(parsed.getTime())) continue;
    if (latest === undefined || parsed.getTime() > latest.getTime()) latest = parsed;
  }
  return latest;
}
