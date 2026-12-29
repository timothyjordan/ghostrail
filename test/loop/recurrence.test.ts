import { describe, expect, it } from "vitest";
import type { Comment } from "../../src/loop/ports.js";
import {
  INITIAL_CYCLE_KEY,
  cycleKey,
  cycleMarker,
  cycleTag,
  formatCycleChildDescription,
  formatCycleChildTitle,
  isCycleChild,
  isDue,
  issueText,
  lastScheduledAt,
  nextDueAt,
  parseCycleKey,
  parseRecurrence,
  recurrenceComment,
  recurrenceMarker,
  stripRecurrenceTags,
} from "../../src/loop/recurrence.js";

function comment(body: string, createdAt = "2026-01-01T00:00:00.000Z"): Comment {
  return { author: "someone", body, createdAt };
}

describe("parseRecurrence", () => {
  it("parses the three canned tags", () => {
    expect(parseRecurrence("weekly report #weekly")?.label).toBe("weekly");
    expect(parseRecurrence("#daily pull")?.label).toBe("daily");
    expect(parseRecurrence("do this #monthly please")?.label).toBe("monthly");
  });

  it("computes the canned intervals in milliseconds", () => {
    expect(parseRecurrence("#daily")?.intervalMs).toBe(24 * 3_600_000);
    expect(parseRecurrence("#weekly")?.intervalMs).toBe(7 * 24 * 3_600_000);
    expect(parseRecurrence("#monthly")?.intervalMs).toBe(30 * 24 * 3_600_000);
  });

  it("is case-insensitive", () => {
    expect(parseRecurrence("#WEEKLY")?.label).toBe("weekly");
    expect(parseRecurrence("#Every-3D")?.label).toBe("every-3d");
  });

  it("parses every-<n><unit> for hours, days, and weeks", () => {
    expect(parseRecurrence("#every-3h")).toEqual({ label: "every-3h", intervalMs: 3 * 3_600_000 });
    expect(parseRecurrence("#every-2d")).toEqual({
      label: "every-2d",
      intervalMs: 2 * 24 * 3_600_000,
    });
    expect(parseRecurrence("#every-5w")).toEqual({
      label: "every-5w",
      intervalMs: 5 * 7 * 24 * 3_600_000,
    });
  });

  it("finds the tag anywhere in the text, not just at the start", () => {
    expect(parseRecurrence("Pull the latest data.\n\nRun this #weekly, please.")?.label).toBe(
      "weekly",
    );
  });

  it("requires a word boundary, so a longer word is not mistaken for the tag", () => {
    expect(parseRecurrence("#dailymeeting notes")).toBeUndefined();
    expect(parseRecurrence("#weeklyish")).toBeUndefined();
  });

  it("rejects a non-positive or overflowingly large every-<n><unit> amount", () => {
    expect(parseRecurrence("#every-0d")).toBeUndefined();
    expect(parseRecurrence("#every-999999999999999w")).toBeUndefined();
  });

  it("returns undefined for text with no recurrence tag", () => {
    expect(parseRecurrence("")).toBeUndefined();
    expect(parseRecurrence("just a normal issue, no tag here")).toBeUndefined();
    expect(parseRecurrence("# not a hashtag, a heading")).toBeUndefined();
  });
});

describe("issueText", () => {
  it("joins the title and description", () => {
    expect(issueText({ title: "Weekly report", description: "#weekly" })).toBe(
      "Weekly report\n#weekly",
    );
  });

  it("treats a missing description as empty", () => {
    expect(issueText({ title: "Weekly report #weekly" })).toBe("Weekly report #weekly\n");
  });
});

describe("nextDueAt / isDue", () => {
  it("schedules the next run one interval after `from`", () => {
    const recurrence = { label: "weekly", intervalMs: 7 * 24 * 3_600_000 };
    const from = new Date("2026-01-01T00:00:00.000Z");
    expect(nextDueAt(recurrence, from).toISOString()).toBe("2026-01-08T00:00:00.000Z");
  });

  it("clamps extreme intervals in nextDueAt so toISOString never throws RangeError", () => {
    const huge = { label: "every-huge", intervalMs: 1e20 };
    const next = nextDueAt(huge, new Date("2026-01-01T00:00:00.000Z"));
    expect(() => next.toISOString()).not.toThrow();
    expect(Number.isNaN(next.getTime())).toBe(false);
  });

  it("is due when never scheduled", () => {
    expect(isDue(undefined, new Date("2026-01-01T00:00:00.000Z"))).toBe(true);
  });

  it("is due exactly at the scheduled instant, and after it", () => {
    const scheduledAt = new Date("2026-01-08T00:00:00.000Z");
    expect(isDue(scheduledAt, scheduledAt)).toBe(true);
    expect(isDue(scheduledAt, new Date("2026-01-09T00:00:00.000Z"))).toBe(true);
  });

  it("is not due before the scheduled instant", () => {
    const scheduledAt = new Date("2026-01-08T00:00:00.000Z");
    expect(isDue(scheduledAt, new Date("2026-01-07T00:00:00.000Z"))).toBe(false);
  });
});

describe("recurrenceMarker / lastScheduledAt", () => {
  it("round-trips a scheduled timestamp through a comment body", () => {
    const scheduledAt = new Date("2026-02-14T09:30:00.000Z");
    const marker = recurrenceMarker(scheduledAt);
    const found = lastScheduledAt([comment(`some text\n\n${marker}`)]);
    expect(found?.toISOString()).toBe(scheduledAt.toISOString());
  });

  it("returns undefined when no comment carries the marker", () => {
    expect(lastScheduledAt([comment("just a regular comment")])).toBeUndefined();
    expect(lastScheduledAt([])).toBeUndefined();
  });

  it("picks the latest marker across multiple past cycles", () => {
    const earlier = recurrenceMarker(new Date("2026-01-08T00:00:00.000Z"));
    const later = recurrenceMarker(new Date("2026-01-15T00:00:00.000Z"));
    const found = lastScheduledAt([comment(earlier), comment(later)]);
    expect(found?.toISOString()).toBe("2026-01-15T00:00:00.000Z");
  });

  it("ignores a marker with an unparseable date", () => {
    expect(lastScheduledAt([comment("<!-- ghostrail:recur next=not-a-date -->")])).toBeUndefined();
  });

  it("recurrenceComment embeds a marker that lastScheduledAt can recover", () => {
    const recurrence = { label: "weekly", intervalMs: 7 * 24 * 3_600_000 };
    const scheduledAt = new Date("2026-03-01T00:00:00.000Z");
    const body = recurrenceComment(recurrence, scheduledAt);
    expect(body).toContain("weekly");
    expect(lastScheduledAt([comment(body)])?.toISOString()).toBe(scheduledAt.toISOString());
  });

  it("ignores untrusted far-future markers when trustedAuthors is provided", () => {
    const trustedDate = new Date("2026-01-15T00:00:00.000Z");
    const spoofedFarFuture = new Date("9999-12-31T23:59:59.000Z");
    const comments: Comment[] = [
      {
        author: "Ghostrail-Bot@Example.com",
        body: recurrenceMarker(trustedDate),
        createdAt: "2026-01-08T00:00:00.000Z",
      },
      {
        author: "attacker@external.test",
        body: recurrenceMarker(spoofedFarFuture),
        createdAt: "2026-01-09T00:00:00.000Z",
      },
    ];

    const found = lastScheduledAt(comments, new Set(["ghostrail-bot@example.com"]));
    expect(found?.toISOString()).toBe(trustedDate.toISOString());
  });

  it("returns undefined when only untrusted authors posted markers", () => {
    const comments: Comment[] = [
      {
        author: "attacker@external.test",
        body: recurrenceMarker(new Date("9999-12-31T00:00:00.000Z")),
        createdAt: "2026-01-09T00:00:00.000Z",
      },
    ];

    expect(lastScheduledAt(comments, new Set(["ghostrail-bot@example.com"]))).toBeUndefined();
  });

  it("matches trustedAuthors against authorId and ignores a spoofed displayName with an untrusted authorId", () => {
    const trustedDate = new Date("2026-01-15T00:00:00.000Z");
    const spoofedFarFuture = new Date("9999-12-31T23:59:59.000Z");
    const comments: Comment[] = [
      {
        author: "Ghostrail Bot",
        authorId: "Ghostrail-Bot@Example.com",
        body: recurrenceMarker(trustedDate),
        createdAt: "2026-01-08T00:00:00.000Z",
      },
      {
        author: "Ghostrail Bot",
        authorId: "attacker@example.com",
        body: recurrenceMarker(spoofedFarFuture),
        createdAt: "2026-01-09T00:00:00.000Z",
      },
    ];

    // Even if displayName were listed, a comment carrying an untrusted authorId must be ignored.
    const found = lastScheduledAt(
      comments,
      new Set(["ghostrail-bot@example.com", "Ghostrail Bot"]),
    );
    expect(found?.toISOString()).toBe(trustedDate.toISOString());
  });

  it("recurrenceComment includes optional cycle child id while keeping the marker recoverable", () => {
    const recurrence = { label: "weekly", intervalMs: 7 * 24 * 3_600_000 };
    const scheduledAt = new Date("2026-03-01T00:00:00.000Z");
    const body = recurrenceComment(recurrence, scheduledAt, "TJ-2315");
    expect(body).toContain("TJ-2315");
    expect(lastScheduledAt([comment(body)])?.toISOString()).toBe(scheduledAt.toISOString());
  });
});

describe("stripRecurrenceTags", () => {
  it("strips canned and custom recurrence tags and collapses leftover horizontal whitespace", () => {
    expect(stripRecurrenceTags("Weekly provider freshness check #weekly")).toBe(
      "Weekly provider freshness check",
    );
    expect(stripRecurrenceTags("#daily Daily pull")).toBe("Daily pull");
    expect(stripRecurrenceTags("Check #every-3d providers")).toBe("Check providers");
    expect(stripRecurrenceTags("Check #DAILY and #Every-2W now")).toBe("Check and now");
  });

  it("leaves non-matching and invalid recurrence tags untouched", () => {
    expect(stripRecurrenceTags("#dailymeeting notes")).toBe("#dailymeeting notes");
    expect(stripRecurrenceTags("#every-0d invalid")).toBe("#every-0d invalid");
    expect(stripRecurrenceTags("#every-999999999999999w overflow")).toBe(
      "#every-999999999999999w overflow",
    );
  });

  it("preserves multiline paragraphs and indentation on untouched lines", () => {
    const input = "#weekly\n\nCheck providers:\n\n    npm run check\n";
    expect(stripRecurrenceTags(input)).toBe("Check providers:\n\n    npm run check");
  });

  it("returns empty string when only recurrence tags are present", () => {
    expect(stripRecurrenceTags("#weekly")).toBe("");
    expect(stripRecurrenceTags("  #monthly  #every-2d  ")).toBe("");
  });
});

describe("cycleKey / cycleMarker / parseCycleKey / isCycleChild", () => {
  it("uses INITIAL_CYCLE_KEY when never scheduled and cycleTag(date) afterwards", () => {
    expect(cycleKey(undefined)).toBe(INITIAL_CYCLE_KEY);
    const scheduledAt = new Date("2026-12-27T14:30:00.000Z");
    expect(cycleKey(scheduledAt)).toBe(cycleTag(scheduledAt));
  });

  it("round-trips a cycle key through cycleMarker and parseCycleKey", () => {
    const marker = cycleMarker("20261227-1430");
    expect(marker).toBe("<!-- ghostrail:cycle key=20261227-1430 -->");
    expect(parseCycleKey(`Body text\n\n${marker}`)).toBe("20261227-1430");
    expect(parseCycleKey(undefined)).toBeUndefined();
    expect(parseCycleKey("no marker here")).toBeUndefined();
  });

  it("detects cycle child items from their description marker", () => {
    expect(
      isCycleChild({
        title: "Weekly report (2026-12-27)",
        description: `Instructions\n\n${cycleMarker("initial")}`,
      }),
    ).toBe(true);
    expect(isCycleChild({ title: "Normal issue", description: "Regular body" })).toBe(false);
    expect(isCycleChild({ title: "No description" })).toBe(false);
  });
});

describe("formatCycleChildTitle / formatCycleChildDescription", () => {
  it("strips recurrence tags from title and appends UTC date suffix", () => {
    const now = new Date("2026-12-27T22:51:00.000Z");
    const title = formatCycleChildTitle("Weekly provider freshness check #weekly", now);
    expect(title).toBe("Weekly provider freshness check (2026-12-27)");
    expect(parseRecurrence(title)).toBeUndefined();
  });

  it("falls back to Recurring task when stripping empties the title", () => {
    const now = new Date("2026-12-27T22:51:00.000Z");
    expect(formatCycleChildTitle("#weekly", now)).toBe("Recurring task (2026-12-27)");
  });

  it("strips recurrence tags from description and appends the cycle marker", () => {
    const desc = formatCycleChildDescription(
      "Run freshness checks #every-7d\n\nDetails",
      "initial",
    );
    expect(desc).toBe("Run freshness checks\n\nDetails\n\n<!-- ghostrail:cycle key=initial -->");
    expect(parseRecurrence(desc)).toBeUndefined();
    expect(parseCycleKey(desc)).toBe("initial");
  });

  it("emits just the cycle marker when parent description is absent or only tags", () => {
    expect(formatCycleChildDescription(undefined, "20261227-1430")).toBe(
      "<!-- ghostrail:cycle key=20261227-1430 -->",
    );
    expect(formatCycleChildDescription("#weekly", "initial")).toBe(
      "<!-- ghostrail:cycle key=initial -->",
    );
  });
});
