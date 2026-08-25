import { type Locator, type Page, expect, test } from "@playwright/test";

/**
 * Browser coverage for the release button (TJ-1679).
 *
 * The button is gated on a ghostrail having a `[release]` section, which the
 * dashboard learns through the `releaseEnabled` dep. `e2e/dashboard-fixture.mjs`
 * answers true for alpha and false for beta, so both sides of the gate are on
 * the page at once.
 *
 * This file exists because the feature shipped with none: `releaseEnabled` was
 * added as a *required* dep that `collectViews` calls for every entry, the
 * fixture (plain `.mjs`, so nothing typechecks it) never gained one, and every
 * `/api/ghostrails` request 500'd. The page rendered empty and 24 dashboard
 * specs failed without a single one of them naming the release button.
 */
test.describe.configure({ mode: "default" });

/** A ghostrail's block on the main dashboard page, found by its name. */
function rail(page: Page, name: string): Locator {
  return page.locator("div.gr").filter({ hasText: name });
}

const releaseBtn = (page: Page, name: string): Locator =>
  rail(page, name).getByRole("button", { name: "release" });

test("the dashboard renders at all, with a row per ghostrail", async ({ page }) => {
  // The regression this file was written for: a missing dep took the whole
  // page out, not just the button.
  await page.goto("/");
  await expect(rail(page, "alpha")).toBeVisible();
  await expect(rail(page, "beta")).toBeVisible();
  await expect(page.locator("p.err")).toHaveCount(0);
});

test("only a ghostrail with a [release] section offers the button", async ({ page }) => {
  await page.goto("/");
  await expect(releaseBtn(page, "alpha")).toBeVisible();
  await expect(releaseBtn(page, "beta")).toHaveCount(0);
});

test("clicking it queues a release and says so, without claiming one happened", async ({
  page,
}) => {
  await page.goto("/");
  const btn = releaseBtn(page, "alpha");
  await btn.click();

  // It reports that the request is queued for the next tick. Saying "released"
  // here would be a lie: at this moment nothing has been cut.
  const status = rail(page, "alpha").locator(".release-status");
  await expect(status).toHaveText(/queued/i);
  await expect(status).not.toHaveText(/released/i);

  // The button comes back enabled, so a failed queue can be retried.
  await expect(btn).toBeEnabled();
});

test("the button posts to the release route and nowhere else", async ({ page }) => {
  await page.goto("/");
  const posts: string[] = [];
  page.on("request", (req) => {
    if (req.method() === "POST") posts.push(new URL(req.url()).pathname);
  });

  await releaseBtn(page, "alpha").click();
  await expect(rail(page, "alpha").locator(".release-status")).toHaveText(/queued/i);

  expect(posts).toEqual(["/api/release"]);
});
