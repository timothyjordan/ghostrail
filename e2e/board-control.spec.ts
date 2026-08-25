import { type Locator, type Page, expect, test } from "@playwright/test";

/**
 * The board's run/pause control and the resilience the page promises around it.
 *
 * Everything asserted here comes from the board page spec: the checkbox must
 * report the flag's real value, a tick or untick must survive a reload, a board
 * that cannot reach the flag must leave the checkbox reading what it read
 * before the click, expanded rows must survive the page's own background
 * refresh with their PR status intact, run text must render as text, and a
 * normal session must produce no uncaught page error and no failed request.
 *
 * The stats strip, the table columns, the panel contents and the links are
 * covered elsewhere.
 */

/** The second board, serving the same runs with no run/pause control. */
const CONTROL_LESS_BOARD = "http://127.0.0.1:5097/";

/** Fixed run text the app under test serves, per the spec's data. */
const RUN_102_ERROR = "gate step 'test' failed: 3 assertions did not hold";
const RUN_103_COMMENT = "The branch already carried this change.";

const runningBox = (page: Page): Locator => page.getByRole("checkbox", { name: "running" });

/** The row carrying a run's summary, found by the item title it shows. */
const summaryRow = (page: Page, title: string): Locator =>
  page.getByRole("row").filter({ hasText: title });

/** A run's twirl control lives in its summary row. */
const twirlFor = (page: Page, title: string): Locator =>
  summaryRow(page, title).getByRole("button");

/** An expanded run's detail panel, found by the run id only the panel names. */
const detailPanel = (page: Page, runId: string): Locator =>
  page.getByRole("row").filter({ hasText: runId });

/**
 * Every HTML tag name appearing in a piece of text. Empty for plain text, which
 * keeps the "injected no element" assertion honest either way.
 */
const tagNamesIn = (text: string): string[] => [
  ...new Set(
    [...text.matchAll(/<\s*\/?\s*([a-zA-Z][a-zA-Z0-9-]*)/g)].map((m) => (m[1] ?? "").toLowerCase()),
  ),
];

/**
 * Counts the page's own periodic reloads of its data. A background refresh is
 * only observable from outside as the page asking the server for its data
 * again, so specs that need "after a refresh" wait on this rather than sleeping.
 */
function countRefreshes(page: Page): () => number {
  let refreshes = 0;
  page.on("response", (response) => {
    if (new URL(response.url()).pathname === "/api/stats") refreshes += 1;
  });
  return () => refreshes;
}

test.describe("run/pause control", () => {
  test("reflects the flag's real value on load, not an assumed one", async ({ page, context }) => {
    await page.goto("/");
    const box = runningBox(page);
    await expect(box).toBeVisible();
    const original = await box.isChecked();

    try {
      // Put the flag somewhere other than where it started, then open the board
      // fresh. A page that assumes a value cannot report the flipped one.
      await box.click();
      await expect(box).toBeChecked({ checked: !original });

      const fresh = await context.newPage();
      await fresh.goto("/");
      await expect(runningBox(fresh)).toBeChecked({ checked: !original });
      await fresh.close();
    } finally {
      // Leave the flag as this file found it so the file is repeatable.
      const restore = await context.newPage();
      await restore.goto("/");
      const restoreBox = runningBox(restore);
      await expect(restoreBox).toBeVisible();
      if ((await restoreBox.isChecked()) !== original) {
        await restoreBox.click();
        await expect(restoreBox).toBeChecked({ checked: original });
      }
      await restore.close();
    }
  });

  test("ticking and unticking changes the flag, and the new value survives a reload", async ({
    page,
  }) => {
    await page.goto("/");
    const box = runningBox(page);
    await expect(box).toBeVisible();
    const original = await box.isChecked();

    try {
      await box.click();
      await expect(box).toBeChecked({ checked: !original });

      await page.reload();
      await expect(runningBox(page)).toBeChecked({ checked: !original });

      // And back the other way: the second flip has to stick just as well.
      await runningBox(page).click();
      await expect(runningBox(page)).toBeChecked({ checked: original });

      await page.reload();
      await expect(runningBox(page)).toBeChecked({ checked: original });
    } finally {
      const box2 = runningBox(page);
      if ((await box2.isChecked()) !== original) {
        await box2.click();
        await expect(box2).toBeChecked({ checked: original });
      }
    }
  });

  test("a board that cannot change the flag leaves the checkbox reading as it did", async ({
    page,
  }) => {
    await page.goto(CONTROL_LESS_BOARD);
    const box = runningBox(page);
    await expect(box).toBeVisible();

    // Per its contract, a board that cannot reach the flag reports running.
    await expect(box).toBeChecked();
    const before = await box.isChecked();

    await box.click();

    // Once the click has settled the checkbox has to read what it read before.
    // The window is deliberately shorter than the page's own refresh of the
    // flag, so a later poll cannot be what rescues a control that never
    // reverted: the revert itself has to do it.
    await expect(box, "the click settles back to the value it started at").toBeChecked({
      checked: before,
      timeout: 1500,
    });

    // And it stays there rather than drifting back to the state it failed to set.
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      expect(await box.isChecked()).toBe(before);
      await new Promise((resolve) => setTimeout(resolve, 200));
    }

    await page.reload();
    await expect(runningBox(page)).toBeChecked({ checked: before });
  });
});

test.describe("resilience", () => {
  test("expanded rows stay expanded across the background refresh, PR status included", async ({
    page,
  }) => {
    // Two full refresh cycles plus page load; the poll below does the waiting.
    test.setTimeout(120_000);

    const refreshes = countRefreshes(page);
    await page.goto("/");

    // A run that opened a PR, so there is fetched PR status to keep.
    await twirlFor(page, "Waiting on CI").click();
    const panel = detailPanel(page, "TJ-101");
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("link", { name: "ci" })).toBeVisible();
    await expect(panel).toContainText(/PR state/i);

    // A second, PR-less row open at the same time: the refresh must not close
    // either of them.
    await twirlFor(page, "The one that failed").click();
    const failedPanel = detailPanel(page, "TJ-102");
    await expect(failedPanel).toBeVisible();

    const before = refreshes();
    await expect
      .poll(refreshes, { timeout: 60_000, message: "waiting for two background refreshes" })
      .toBeGreaterThan(before + 1);

    await expect(panel).toBeVisible();
    await expect(failedPanel).toBeVisible();
    await expect(panel).toContainText(/PR state/i);
    await expect(panel.getByRole("link", { name: "ci" })).toBeVisible();
  });

  test("renders run text as text, injecting no element into the page", async ({ page }) => {
    await page.goto("/");

    await twirlFor(page, "The one that failed").click();
    await twirlFor(page, "Nothing to do").click();

    const cases: Array<[Locator, string]> = [
      [detailPanel(page, "TJ-102"), RUN_102_ERROR],
      [detailPanel(page, "TJ-103"), RUN_103_COMMENT],
    ];

    for (const [panel, text] of cases) {
      await expect(panel).toBeVisible();

      // The characters themselves are on screen.
      await expect(panel).toContainText(text);

      // And they are all in one leaf element. Had any of the text been parsed
      // as markup, it would have been split across elements and no single
      // childless element would carry the whole string.
      const leaf = panel.locator("*:not(:has(*))").filter({ hasText: text });
      await expect(leaf).toHaveCount(1);

      // Nothing the text could have named exists as an element anywhere on the
      // page. Vacuous for text without markup, which is the point: this holds
      // whatever the fixture's text turns out to contain.
      for (const tag of tagNamesIn(text)) {
        await expect(page.locator(tag)).toHaveCount(0);
      }
    }
  });

  test("loads and runs with no uncaught page error and no failed request", async ({ page }) => {
    test.setTimeout(120_000);

    const pageErrors: string[] = [];
    const failedRequests: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(`${error.name}: ${error.message}`));
    page.on("requestfailed", (request) =>
      failedRequests.push(`${request.method()} ${request.url()} ${request.failure()?.errorText}`),
    );

    const refreshes = countRefreshes(page);
    await page.goto("/");
    await expect(runningBox(page)).toBeVisible();

    // A normal session: expand a row, expand another, tick the control and put
    // it back, sit through a background refresh, then collapse what was opened.
    await twirlFor(page, "Waiting on CI").click();
    await expect(detailPanel(page, "TJ-101")).toBeVisible();
    await twirlFor(page, "Still going").click();
    await expect(detailPanel(page, "TJ-104")).toBeVisible();

    const box = runningBox(page);
    const original = await box.isChecked();
    await box.click();
    await expect(box).toBeChecked({ checked: !original });
    await box.click();
    await expect(box).toBeChecked({ checked: original });

    const before = refreshes();
    await expect.poll(refreshes, { timeout: 60_000 }).toBeGreaterThan(before);

    await twirlFor(page, "Waiting on CI").click();
    await twirlFor(page, "Still going").click();

    expect(pageErrors).toEqual([]);
    expect(failedRequests).toEqual([]);
  });
});
