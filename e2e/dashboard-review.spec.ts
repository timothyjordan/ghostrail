import { type Locator, type Page, expect, test } from "@playwright/test";

/**
 * Browser coverage for review mode and the "resolve conflicts and merge"
 * button, written against `specs/dashboard-review-mode.spec.md` and
 * `specs/review-needs-action.spec.md`.
 *
 * Alpha's fixture (`e2e/dashboard-fixture.mjs`) has five runs, but the one
 * still going (`ALPHA_RUNNING`, no terminal state) needs no action yet, so
 * review mode's Prev/Next only ever steps through the other four.
 *
 * Runs after `dashboard-detail.spec.ts` (alphabetically "review" sorts after
 * "detail"), so PR 101's CI-timing window has already settled by the time
 * these tests touch it; per that file's fixture comment, later specs may
 * expand or view PR 101's row as long as they do not assert on its transient
 * in-progress/success value. None of the assertions below do. The
 * merge-trigger tests use PR 53 (stable, never mutates) and gamma's PR 900
 * (its own isolated ghostrail), never PR 101.
 */
test.describe.configure({ mode: "default" });

const ALPHA_MERGED = "Ship the merged one"; // TJ-100, PR 53, merged
const ALPHA_WAITING = "Waiting on CI"; // TJ-101, PR 101
const ALPHA_FAILED = "The one that failed"; // TJ-102, no PR
const ALPHA_NOOP = "Nothing to do"; // TJ-103, no PR
const ALPHA_RUNNING = "Still going"; // TJ-104, no PR, still in progress
const GAMMA_RUN = "Needs a rebase"; // TJ-300, PR 900, gamma's trigger always fails

/** A ghostrail's block on the main dashboard page, found by its name. */
function rail(page: Page, name: string): Locator {
  return page.locator("div.gr").filter({ hasText: name });
}

function reviewLink(page: Page, name: string): Locator {
  return rail(page, name).getByRole("link", { name: "review" });
}

const heading = (page: Page): Locator => page.locator("#body .title");
const position = (page: Page): Locator => page.locator("#pos");
const prevBtn = (page: Page): Locator => page.getByRole("button", { name: /prev/i });
const nextBtn = (page: Page): Locator => page.getByRole("button", { name: /next/i });
const mergeBtn = (page: Page): Locator =>
  page.getByRole("button", { name: "resolve conflicts and merge" });

test("each ghostrail's header line links to review mode scoped to that ghostrail", async ({
  page,
}) => {
  await page.goto("/");
  await expect(reviewLink(page, "alpha")).toBeVisible();
  await expect(reviewLink(page, "beta")).toBeVisible();

  await reviewLink(page, "alpha").click();
  await expect(page).toHaveURL(/\/review\?path=%2Frepos%2Falpha/);
  await expect(heading(page)).toHaveText(ALPHA_MERGED);
});

test("opens the newest run by default, with Prev disabled and Next enabled", async ({ page }) => {
  await page.goto("/review?path=%2Frepos%2Falpha");
  await expect(heading(page)).toHaveText(ALPHA_MERGED);
  await expect(position(page)).toHaveText("run 1 of 4");
  await expect(prevBtn(page)).toBeDisabled();
  await expect(nextBtn(page)).toBeEnabled();
});

test("Prev/Next step one run at a time through the ghostrail's runs that need action, and back", async ({
  page,
}) => {
  await page.goto("/review?path=%2Frepos%2Falpha");

  await nextBtn(page).click();
  await expect(heading(page)).toHaveText(ALPHA_WAITING);
  await expect(position(page)).toHaveText("run 2 of 4");
  await expect(page).toHaveURL(/[?&]run=aaaaaaaa-0000-0000-0000-000000000002/);

  await nextBtn(page).click();
  await expect(heading(page)).toHaveText(ALPHA_FAILED);
  await expect(position(page)).toHaveText("run 3 of 4");

  await nextBtn(page).click();
  await expect(heading(page)).toHaveText(ALPHA_NOOP);
  await expect(position(page)).toHaveText("run 4 of 4");
  await expect(nextBtn(page)).toBeDisabled();

  await prevBtn(page).click();
  await prevBtn(page).click();
  await prevBtn(page).click();
  await expect(heading(page)).toHaveText(ALPHA_MERGED);
  await expect(position(page)).toHaveText("run 1 of 4");
  await expect(prevBtn(page)).toBeDisabled();
});

test("a ?run= query opens that specific run rather than the newest", async ({ page }) => {
  await page.goto("/review?path=%2Frepos%2Falpha&run=aaaaaaaa-0000-0000-0000-000000000003");
  await expect(heading(page)).toHaveText(ALPHA_FAILED);
  await expect(position(page)).toHaveText("run 3 of 4");
});

test("the run still going never appears: it needs no action yet (TJ-1677)", async ({ page }) => {
  await page.goto("/review?path=%2Frepos%2Falpha");
  await expect(page.getByText(ALPHA_RUNNING)).toHaveCount(0);
  await nextBtn(page).click();
  await nextBtn(page).click();
  await nextBtn(page).click();
  await expect(page.getByText(ALPHA_RUNNING)).toHaveCount(0);
  await expect(nextBtn(page)).toBeDisabled();
});

test("a ?run= naming a run that needs no action falls back to the newest one that does (TJ-1677)", async ({
  page,
}) => {
  await page.goto("/review?path=%2Frepos%2Falpha&run=aaaaaaaa-0000-0000-0000-000000000005");
  await expect(heading(page)).toHaveText(ALPHA_MERGED);
  await expect(position(page)).toHaveText("run 1 of 4");
});

test("the links the panel renders open in a new tab (TJ-1653)", async ({ page }) => {
  await page.goto("/review?path=%2Frepos%2Falpha");
  await expect(heading(page)).toHaveText(ALPHA_MERGED);
  const links = page.locator("#body a");
  const count = await links.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i++) {
    await expect(links.nth(i)).toHaveAttribute("target", "_blank");
    await expect(links.nth(i)).toHaveAttribute("rel", "noopener noreferrer");
  }
});

test("review mode is scoped to one ghostrail: beta shows only beta's run", async ({ page }) => {
  await page.goto("/review?path=%2Frepos%2Fbeta");
  await expect(heading(page)).toHaveText("Blocked on a question");
  await expect(position(page)).toHaveText("run 1 of 1");
  await expect(prevBtn(page)).toBeDisabled();
  await expect(nextBtn(page)).toBeDisabled();
  for (const title of [ALPHA_MERGED, ALPHA_WAITING, ALPHA_FAILED, ALPHA_NOOP, ALPHA_RUNNING]) {
    await expect(page.getByText(title)).toHaveCount(0);
  }
});

test("the merge button is absent for a run with no PR", async ({ page }) => {
  await page.goto("/review?path=%2Frepos%2Falpha&run=aaaaaaaa-0000-0000-0000-000000000004");
  await expect(heading(page)).toHaveText(ALPHA_NOOP);
  await expect(mergeBtn(page)).toHaveCount(0);
});

test("clicking the merge button posts the trigger and shows a confirmation, never a claim of a completed merge", async ({
  page,
}) => {
  await page.goto("/review?path=%2Frepos%2Falpha");
  await expect(heading(page)).toHaveText(ALPHA_MERGED);

  await expect(mergeBtn(page)).toBeEnabled();
  await mergeBtn(page).click();
  await expect(mergeBtn(page)).toBeDisabled();
  await expect(page.locator(".merge-status")).toHaveText(/posted/i);
  await expect(page.locator(".merge-status")).not.toHaveText(/merged/i);
});

test("a failed merge trigger shows the failure and lets the button be retried", async ({
  page,
}) => {
  await page.goto("/review?path=%2Frepos%2Fgamma");
  await expect(heading(page)).toHaveText(GAMMA_RUN);

  await mergeBtn(page).click();
  await expect(page.locator(".merge-status")).toHaveText(/failed/i);
  await expect(page.locator(".merge-status")).toContainText("simulated failure");
  // A failed attempt re-enables the button rather than leaving it stuck.
  await expect(mergeBtn(page)).toBeEnabled();
});

test("the back link returns to the main dashboard", async ({ page }) => {
  await page.goto("/review?path=%2Frepos%2Falpha");
  await page.getByRole("link", { name: /back to the dashboard/i }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(reviewLink(page, "alpha")).toBeVisible();
});

test("the twirl-down panel on the main dashboard has the same merge button", async ({ page }) => {
  await page.goto("/");
  const row = page.getByRole("row").filter({ hasText: ALPHA_MERGED });
  await row.getByRole("button").first().click();

  const panel = row.locator("xpath=following-sibling::tr[1]");
  const button = panel.getByRole("button", { name: "resolve conflicts and merge" });
  await expect(button).toBeVisible();
  await button.click();
  await expect(panel.locator(".merge-status")).toHaveText(/posted/i);
});

test("review page renders with the ghostrail.dev nocturnal theme and GhostMark (TJ-2301)", async ({
  page,
}) => {
  await page.goto("/review?path=%2Frepos%2Falpha");
  await expect(heading(page)).toHaveText(ALPHA_MERGED);

  const bodyBg = await page.evaluate(() => {
    const view = globalThis as unknown as {
      document: { body: object };
      getComputedStyle(node: object): { backgroundColor: string };
    };
    return view.getComputedStyle(view.document.body).backgroundColor;
  });
  expect(bodyBg).toBe("rgb(11, 16, 38)");
  await expect(page.locator("header.departure-bar svg.ghost-mark")).toBeVisible();
});
