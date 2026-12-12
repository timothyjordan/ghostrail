import { describe, expect, it } from "vitest";
import type { EligibleFilter } from "../../src/config/schema.js";
import type { Source, WorkItem } from "../../src/loop/ports.js";
import { lastScheduledAt, recurrenceComment } from "../../src/loop/recurrence.js";
import { GHOSTRAIL_MARKER } from "../../src/publish/githost.js";

/** A comment pre-seeded on a tracker issue before a conformance test runs. */
export interface SeedComment {
  /** Display author name/handle. Omit or leave empty to test the "unknown" fallback. */
  author?: string;
  /** Optional immutable author identifier (e.g. email or user id). */
  authorId?: string;
  body: string;
  /** ISO-8601 timestamp. */
  createdAt: string;
}

/** An issue pre-seeded in an adapter harness before a conformance test runs. */
export interface SeedIssue {
  /** Stable logical key used inside tests; the harness maps it to the adapter's WorkItem id. */
  key: string;
  title: string;
  url?: string;
  description?: string;
  /** Abstract lifecycle state mapped to the tracker's native state/label model. */
  status: "eligible" | "in-progress" | "closed";
  labels?: string[];
  /** Abstract assignee: "bot", a human key (e.g. "alice"), or undefined for unassigned. */
  assignee?: "bot" | string;
  comments?: SeedComment[];
}

/** Input configuration for creating one isolated, zero-network adapter harness instance. */
export interface SourceScenario {
  eligible: EligibleFilter;
  issues: SeedIssue[];
  maxItems?: number;
  /** When true, every transport call fails with an error. */
  failTransport?: boolean;
}

/** A stateful in-memory harness wrapping one concrete Source instance for a single test. */
export interface SourceHarnessInstance {
  source: Source;
  /** Return a WorkItem handle for a seeded issue without calling listEligible(). */
  itemFor(key: string): WorkItem;
  /** Current assignees of a seeded issue, normalized to "bot" or human keys. */
  assigneesOf(key: string): string[];
  /** Raw comment bodies currently stored on the tracker for a seeded issue. */
  rawCommentsOf(key: string): string[];
  /** Simulate an external actor claiming an issue concurrently before this source claims it. */
  claimExternally(key: string, actor?: string): void;
}

/** Registration entry for plugging a Source adapter into the shared conformance suite. */
export interface SourceAdapterRegistration {
  name: string;
  create(scenario: SourceScenario): SourceHarnessInstance;
}

/**
 * Register the shared source-adapter conformance suite. Every Source
 * implementation (Linear, GitHub Issues, and future adapters such as Beads)
 * must satisfy this contract so eligibility, claim, comment, reset, human
 * handback, and recurrence-trust semantics stay consistent across trackers.
 */
export function sourceConformance(adapter: SourceAdapterRegistration): void {
  describe(`${adapter.name} source conformance`, () => {
    describe("listEligible", () => {
      it("returns an empty list when no issues exist", async () => {
        const { source } = adapter.create({
          eligible: { labels: ["factory"], assignee: "unassigned" },
          issues: [],
        });

        await expect(source.listEligible()).resolves.toEqual([]);
      });

      it("returns an empty list when maxItems is zero or negative", async () => {
        const seed: SeedIssue = {
          key: "a",
          title: "Ready item",
          status: "eligible",
          labels: ["factory"],
        };
        const zeroHarness = adapter.create({
          eligible: { labels: ["factory"], assignee: "unassigned" },
          issues: [seed],
          maxItems: 0,
        });
        const negHarness = adapter.create({
          eligible: { labels: ["factory"], assignee: "unassigned" },
          issues: [seed],
          maxItems: -2,
        });

        await expect(zeroHarness.source.listEligible()).resolves.toEqual([]);
        await expect(negHarness.source.listEligible()).resolves.toEqual([]);
      });

      it("maps WorkItem fields, trims descriptions, and omits whitespace-only descriptions", async () => {
        const harness = adapter.create({
          eligible: { labels: ["factory"], assignee: "unassigned" },
          issues: [
            {
              key: "with-desc",
              title: "With description",
              url: "https://tracker.example/issues/1",
              description: "  First line\nSecond line  ",
              status: "eligible",
              labels: ["factory"],
            },
            {
              key: "blank-desc",
              title: "Blank description",
              description: "   \n\t  ",
              status: "eligible",
              labels: ["factory"],
            },
            {
              key: "no-desc",
              title: "No description",
              status: "eligible",
              labels: ["factory"],
            },
          ],
        });

        const items = await harness.source.listEligible();
        const byId = new Map(items.map((item) => [item.id, item]));

        const withDesc = byId.get(harness.itemFor("with-desc").id);
        expect(withDesc).toEqual({
          id: harness.itemFor("with-desc").id,
          title: "With description",
          url: "https://tracker.example/issues/1",
          description: "First line\nSecond line",
        });

        const blankDesc = byId.get(harness.itemFor("blank-desc").id);
        expect(blankDesc).toBeDefined();
        expect(blankDesc?.title).toBe("Blank description");
        expect(blankDesc?.description).toBeUndefined();
        expect("description" in (blankDesc ?? {})).toBe(false);

        const noDesc = byId.get(harness.itemFor("no-desc").id);
        expect(noDesc).toBeDefined();
        expect(noDesc?.description).toBeUndefined();
      });

      it("applies cumulative AND filtering across multiple labels", async () => {
        const harness = adapter.create({
          eligible: { labels: ["factory", "ready"], assignee: "unassigned" },
          issues: [
            {
              key: "both",
              title: "Has both labels",
              status: "eligible",
              labels: ["factory", "ready", "extra"],
            },
            {
              key: "only-factory",
              title: "Only factory",
              status: "eligible",
              labels: ["factory"],
            },
            {
              key: "only-ready",
              title: "Only ready",
              status: "eligible",
              labels: ["ready"],
            },
            {
              key: "none",
              title: "No labels",
              status: "eligible",
              labels: [],
            },
          ],
        });

        const items = await harness.source.listEligible();
        expect(items.map((item) => item.id)).toEqual([harness.itemFor("both").id]);
      });

      it("filters to unassigned items when assignee is 'unassigned'", async () => {
        const harness = adapter.create({
          eligible: { labels: ["factory"], assignee: "unassigned" },
          issues: [
            { key: "free", title: "Unassigned", status: "eligible", labels: ["factory"] },
            {
              key: "human",
              title: "Assigned to human",
              status: "eligible",
              labels: ["factory"],
              assignee: "alice",
            },
            {
              key: "bot",
              title: "Assigned to bot",
              status: "eligible",
              labels: ["factory"],
              assignee: "bot",
            },
          ],
        });

        const items = await harness.source.listEligible();
        expect(items.map((item) => item.id)).toEqual([harness.itemFor("free").id]);
      });

      it("filters to bot-assigned items when assignee is 'me'", async () => {
        const harness = adapter.create({
          eligible: { labels: ["factory"], assignee: "me" },
          issues: [
            {
              key: "mine",
              title: "Assigned to bot",
              status: "eligible",
              labels: ["factory"],
              assignee: "bot",
            },
            { key: "free", title: "Unassigned", status: "eligible", labels: ["factory"] },
            {
              key: "human",
              title: "Assigned to human",
              status: "eligible",
              labels: ["factory"],
              assignee: "alice",
            },
          ],
        });

        const items = await harness.source.listEligible();
        expect(items.map((item) => item.id)).toEqual([harness.itemFor("mine").id]);
      });

      it("excludes in-progress and closed items", async () => {
        const harness = adapter.create({
          eligible: { labels: ["factory"], assignee: "unassigned" },
          issues: [
            { key: "open", title: "Open eligible", status: "eligible", labels: ["factory"] },
            {
              key: "active",
              title: "Already in progress",
              status: "in-progress",
              labels: ["factory"],
              assignee: "bot",
            },
            { key: "done", title: "Already closed", status: "closed", labels: ["factory"] },
          ],
        });

        const items = await harness.source.listEligible();
        expect(items.map((item) => item.id)).toEqual([harness.itemFor("open").id]);
      });

      it("excludes in-progress items before applying maxItems when assignee is 'me' or omitted", async () => {
        const meHarness = adapter.create({
          eligible: { labels: ["factory"], assignee: "me" },
          maxItems: 1,
          issues: [
            {
              key: "active",
              title: "Already claimed by bot",
              status: "in-progress",
              labels: ["factory"],
              assignee: "bot",
            },
            {
              key: "ready",
              title: "Ready for bot",
              status: "eligible",
              labels: ["factory"],
              assignee: "bot",
            },
          ],
        });
        const meItems = await meHarness.source.listEligible();
        expect(meItems.map((item) => item.id)).toEqual([meHarness.itemFor("ready").id]);

        const labelOnlyHarness = adapter.create({
          eligible: { labels: ["factory"] },
          maxItems: 1,
          issues: [
            {
              key: "active",
              title: "Already in progress",
              status: "in-progress",
              labels: ["factory"],
            },
            {
              key: "ready",
              title: "Unstarted",
              status: "eligible",
              labels: ["factory"],
            },
          ],
        });
        const labelOnlyItems = await labelOnlyHarness.source.listEligible();
        expect(labelOnlyItems.map((item) => item.id)).toEqual([
          labelOnlyHarness.itemFor("ready").id,
        ]);
      });

      it("propagates transport errors", async () => {
        const { source } = adapter.create({
          eligible: { labels: ["factory"], assignee: "unassigned" },
          issues: [],
          failTransport: true,
        });

        await expect(source.listEligible()).rejects.toThrow();
      });
    });

    describe("claim", () => {
      it("claims an eligible item, assigns the bot, removes it from listEligible, and returns true", async () => {
        const harness = adapter.create({
          eligible: { labels: ["factory"], assignee: "unassigned" },
          issues: [{ key: "item-1", title: "Claim me", status: "eligible", labels: ["factory"] }],
        });

        const [item] = await harness.source.listEligible();
        expect(item).toBeDefined();

        const claimed = await harness.source.claim(item as WorkItem);
        expect(claimed).toBe(true);
        expect(harness.assigneesOf("item-1")).toContain("bot");

        const remaining = await harness.source.listEligible();
        expect(remaining).toEqual([]);
      });

      it("is idempotent: claiming the same item twice returns true then false", async () => {
        const harness = adapter.create({
          eligible: { labels: ["factory"], assignee: "unassigned" },
          issues: [{ key: "item-1", title: "Claim once", status: "eligible", labels: ["factory"] }],
        });

        const [item] = await harness.source.listEligible();
        expect(item).toBeDefined();

        await expect(harness.source.claim(item as WorkItem)).resolves.toBe(true);
        await expect(harness.source.claim(item as WorkItem)).resolves.toBe(false);
      });

      it("returns false when another actor claims the item concurrently", async () => {
        const harness = adapter.create({
          eligible: { labels: ["factory"], assignee: "unassigned" },
          issues: [{ key: "item-1", title: "Race item", status: "eligible", labels: ["factory"] }],
        });

        const [item] = await harness.source.listEligible();
        expect(item).toBeDefined();

        harness.claimExternally("item-1", "other-worker");

        await expect(harness.source.claim(item as WorkItem)).resolves.toBe(false);
        expect(harness.assigneesOf("item-1")).not.toContain("bot");
      });

      it("claims on the first call and rejects the second call in assignee 'me' mode", async () => {
        const harness = adapter.create({
          eligible: { labels: ["factory"], assignee: "me" },
          issues: [
            {
              key: "item-1",
              title: "Bot-assigned item",
              status: "eligible",
              labels: ["factory"],
              assignee: "bot",
            },
          ],
        });

        const [item] = await harness.source.listEligible();
        expect(item).toBeDefined();

        await expect(harness.source.claim(item as WorkItem)).resolves.toBe(true);
        await expect(harness.source.claim(item as WorkItem)).resolves.toBe(false);
      });

      it("propagates transport errors", async () => {
        const harness = adapter.create({
          eligible: { labels: ["factory"], assignee: "unassigned" },
          issues: [{ key: "item-1", title: "Broken", status: "eligible", labels: ["factory"] }],
          failTransport: true,
        });

        await expect(harness.source.claim(harness.itemFor("item-1"))).rejects.toThrow();
      });
    });

    describe("comment and listComments", () => {
      it("appends GHOSTRAIL_MARKER and works without a prior listEligible call", async () => {
        const harness = adapter.create({
          eligible: { labels: ["factory"], assignee: "unassigned" },
          issues: [
            { key: "item-1", title: "Comment target", status: "eligible", labels: ["factory"] },
          ],
        });

        await harness.source.comment(harness.itemFor("item-1"), "Build passed");

        const raw = harness.rawCommentsOf("item-1");
        expect(raw).toHaveLength(1);
        expect(raw[0]).toContain("Build passed");
        expect(raw[0]).toContain(GHOSTRAIL_MARKER);
      });

      it("lists comments oldest-first without a prior listEligible call and falls back to 'unknown' author", async () => {
        const harness = adapter.create({
          eligible: { labels: ["factory"], assignee: "unassigned" },
          issues: [
            {
              key: "item-1",
              title: "Commented item",
              status: "eligible",
              labels: ["factory"],
              comments: [
                {
                  author: "alice",
                  authorId: "alice@example.test",
                  body: "First comment",
                  createdAt: "2026-01-01T10:00:00.000Z",
                },
                {
                  body: "Anonymous comment",
                  createdAt: "2026-01-01T11:00:00.000Z",
                },
                {
                  author: "bob",
                  authorId: "bob@example.test",
                  body: "Latest comment",
                  createdAt: "2026-01-01T12:00:00.000Z",
                },
              ],
            },
          ],
        });

        const comments = await harness.source.listComments(harness.itemFor("item-1"));
        expect(comments).toHaveLength(3);
        expect(comments.map((c) => c.body)).toEqual([
          "First comment",
          "Anonymous comment",
          "Latest comment",
        ]);
        expect(comments.map((c) => c.author)).toEqual(["alice", "unknown", "bob"]);
        expect(comments.map((c) => c.createdAt)).toEqual([
          "2026-01-01T10:00:00.000Z",
          "2026-01-01T11:00:00.000Z",
          "2026-01-01T12:00:00.000Z",
        ]);
      });

      it("round-trips a posted comment through listComments", async () => {
        const harness = adapter.create({
          eligible: { labels: ["factory"], assignee: "unassigned" },
          issues: [{ key: "item-1", title: "Round-trip", status: "eligible", labels: ["factory"] }],
        });
        const item = harness.itemFor("item-1");

        await harness.source.comment(item, "Status update");
        const comments = await harness.source.listComments(item);

        expect(comments).toHaveLength(1);
        expect(comments[0]?.body).toContain("Status update");
        expect(comments[0]?.body).toContain(GHOSTRAIL_MARKER);
      });

      it("propagates transport errors from comment and listComments", async () => {
        const harness = adapter.create({
          eligible: { labels: ["factory"], assignee: "unassigned" },
          issues: [{ key: "item-1", title: "Broken", status: "eligible", labels: ["factory"] }],
          failTransport: true,
        });
        const item = harness.itemFor("item-1");

        await expect(harness.source.comment(item, "hello")).rejects.toThrow();
        await expect(harness.source.listComments(item)).rejects.toThrow();
      });
    });

    describe("reset", () => {
      it("returns a claimed item to the eligible pool in assignee 'unassigned' mode", async () => {
        const harness = adapter.create({
          eligible: { labels: ["factory"], assignee: "unassigned" },
          issues: [{ key: "item-1", title: "Retryable", status: "eligible", labels: ["factory"] }],
        });

        const [item] = await harness.source.listEligible();
        expect(item).toBeDefined();

        await expect(harness.source.claim(item as WorkItem)).resolves.toBe(true);
        await expect(harness.source.listEligible()).resolves.toEqual([]);

        await harness.source.reset(item as WorkItem);

        expect(harness.assigneesOf("item-1")).not.toContain("bot");
        const relisted = await harness.source.listEligible();
        expect(relisted.map((i) => i.id)).toEqual([(item as WorkItem).id]);
        await expect(harness.source.claim(item as WorkItem)).resolves.toBe(true);
      });

      it("returns a claimed item to the eligible pool while keeping bot assigned in assignee 'me' mode", async () => {
        const harness = adapter.create({
          eligible: { labels: ["factory"], assignee: "me" },
          issues: [
            {
              key: "item-1",
              title: "Recurring bot item",
              status: "eligible",
              labels: ["factory"],
              assignee: "bot",
            },
          ],
        });

        const [item] = await harness.source.listEligible();
        expect(item).toBeDefined();

        await expect(harness.source.claim(item as WorkItem)).resolves.toBe(true);
        await expect(harness.source.claim(item as WorkItem)).resolves.toBe(false);

        await harness.source.reset(item as WorkItem);

        expect(harness.assigneesOf("item-1")).toContain("bot");
        const relisted = await harness.source.listEligible();
        expect(relisted.map((i) => i.id)).toEqual([(item as WorkItem).id]);
        await expect(harness.source.claim(item as WorkItem)).resolves.toBe(true);
      });
    });

    describe("reassignToHuman", () => {
      it("restores the prior human assignee recorded before claim and removes the bot", async () => {
        const harness = adapter.create({
          eligible: { labels: ["factory"] },
          issues: [
            {
              key: "item-1",
              title: "Needs human input",
              status: "eligible",
              labels: ["factory"],
              assignee: "alice",
            },
          ],
        });

        const [item] = await harness.source.listEligible();
        expect(item).toBeDefined();

        await expect(harness.source.claim(item as WorkItem)).resolves.toBe(true);
        await harness.source.reassignToHuman(item as WorkItem);

        const assignees = harness.assigneesOf("item-1");
        expect(assignees).toContain("alice");
        expect(assignees).not.toContain("bot");
      });

      it("removes the bot cleanly when no prior human assignee existed", async () => {
        const harness = adapter.create({
          eligible: { labels: ["factory"], assignee: "unassigned" },
          issues: [
            {
              key: "item-1",
              title: "Unowned blocked item",
              status: "eligible",
              labels: ["factory"],
            },
          ],
        });

        const [item] = await harness.source.listEligible();
        expect(item).toBeDefined();

        await expect(harness.source.claim(item as WorkItem)).resolves.toBe(true);
        await harness.source.reassignToHuman(item as WorkItem);

        expect(harness.assigneesOf("item-1")).toEqual([]);
        await expect(harness.source.listEligible()).resolves.toEqual([]);
      });
    });

    describe("getTrustedAuthors", () => {
      it("authorizes bot-posted recurrence markers in lastScheduledAt when implemented", async () => {
        const scheduledAt = new Date("2026-12-20T00:00:00.000Z");
        const spoofedAt = new Date("2027-01-01T00:00:00.000Z");
        const harness = adapter.create({
          eligible: { labels: ["factory"], assignee: "unassigned" },
          issues: [
            {
              key: "item-1",
              title: "Weekly digest #weekly",
              status: "eligible",
              labels: ["factory"],
              comments: [
                {
                  author: "external-user",
                  authorId: "external-user@example.test",
                  body: recurrenceComment(
                    { label: "weekly", intervalMs: 7 * 86_400_000 },
                    spoofedAt,
                  ),
                  createdAt: "2026-12-10T00:00:00.000Z",
                },
              ],
            },
          ],
        });

        if (harness.source.getTrustedAuthors === undefined) return;

        const trusted = await harness.source.getTrustedAuthors();
        expect(trusted.length).toBeGreaterThan(0);

        const item = harness.itemFor("item-1");
        await harness.source.comment(
          item,
          recurrenceComment({ label: "weekly", intervalMs: 7 * 86_400_000 }, scheduledAt),
        );
        const comments = await harness.source.listComments(item);

        const resolved = lastScheduledAt(comments, new Set(trusted));
        expect(resolved?.toISOString()).toBe(scheduledAt.toISOString());
      });
    });
  });
}
