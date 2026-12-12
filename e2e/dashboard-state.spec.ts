import { type Locator, type Page, expect, test } from "@playwright/test";

/**
 * State, persistence, and resilience for the cross-ghostrail dashboard page.
 *
 * The oracle for every assertion in this file is
 * `.testbotpro/specs/dashboardPage.md`, not the page's implementation. The
 * fixture server serves the fixed data that spec describes: a ghostrail
 * `alpha` (`/repos/alpha`, unit state `active`, watch ticked, four runs) and a
 * ghostrail `beta` (`/repos/beta`, unit state `inactive`, watch unticked, one
 * run).
 *
 * These tests share one long-lived fixture server, and one of them changes a
 * watch flag, so they run in file order in a single worker and put the flag
 * back when they are done.
 */
test.describe.configure({ mode: "default" });

/** The page's background poll interval, measured against the running app. */
const POLL_MS = 10_000;

/** A ghostrail's block on the page, found by the ghostrail's name. */
function rail(page: Page, name: "alpha" | "beta"): Locator {
  return page.locator("div.gr").filter({ hasText: name });
}

/** The watch checkbox for one ghostrail. */
function watchBox(page: Page, name: "alpha" | "beta"): Locator {
  return rail(page, name).getByRole("checkbox");
}

/** The summary row for a run, found by the run's item title. */
function runRow(page: Page, title: string): Locator {
  return page.getByRole("row").filter({ hasText: title });
}

/** The twirl control on a run's summary row. */
function twirl(page: Page, title: string): Locator {
  return runRow(page, title).getByRole("button");
}

/**
 * A twirl's rendered `transform`, or undefined when it could not be read off a
 * node that is still in the document.
 *
 * The page re-renders on its own poll, which detaches the node a locator has
 * already resolved. `getComputedStyle` on a detached node reports every
 * property as "", a value no attached twirl ever has. Reading one as if it
 * were a real style is what made this file's collapsed reference "" and left
 * it comparing unequal to every later read (TJ-1688). Report the failed read
 * instead of dressing it up as "", so the caller can poll again.
 */
async function twirlLook(twirl: Locator): Promise<string | undefined> {
  return twirl.evaluate((node) =>
    node.isConnected ? node.ownerDocument.defaultView?.getComputedStyle(node).transform : undefined,
  );
}

/**
 * Whether `target` currently looks like `control`, reading both in one pass so
 * a re-render between the reads cannot measure a stale look against a fresh
 * one. Undefined when either read raced a re-render, which polls again.
 */
async function looksAlike(target: Locator, control: Locator): Promise<boolean | undefined> {
  const [targetLook, controlLook] = await Promise.all([twirlLook(target), twirlLook(control)]);
  if (targetLook === undefined || controlLook === undefined) return undefined;
  return targetLook === controlLook;
}

/** Set a ghostrail's watch flag to `want` through the page, and confirm it. */
async function setWatch(page: Page, name: "alpha" | "beta", want: boolean): Promise<void> {
  const box = watchBox(page, name);
  if ((await box.isChecked()) !== want) await box.click();
  await expect(box).toBeChecked({ checked: want });
}

test("shows each ghostrail's watch flag as a checkbox, with the unit state kept separate", async ({
  page,
}) => {
  await page.goto("/");

  // Spec: ticked for the ghostrail whose watch flag is on, unticked for the
  // one whose flag is off.
  await expect(watchBox(page, "alpha")).toBeChecked();
  await expect(watchBox(page, "beta")).not.toBeChecked();

  // Spec: the live unit state is shown separately from the checkbox. alpha is
  // `active` and beta is `inactive`, each rendered next to (not as) its box.
  await expect(rail(page, "alpha").getByText("active", { exact: true })).toBeVisible();
  await expect(rail(page, "beta").getByText("inactive", { exact: true })).toBeVisible();

  // The state readout must not be the checkbox itself.
  const alphaState = rail(page, "alpha").getByText("active", { exact: true });
  await expect(alphaState).not.toHaveAttribute("type", "checkbox");
});

test("a watch change survives a reload, and does not move the unit state", async ({ page }) => {
  await page.goto("/");
  await expect(watchBox(page, "beta")).not.toBeChecked();

  try {
    // Tick beta's box: the spec says the new value must be there after reload.
    await setWatch(page, "beta", true);
    await page.reload();
    await expect(watchBox(page, "beta")).toBeChecked();

    // Watch and unit state are different things: beta's unit state is
    // `inactive` and must stay `inactive` even with watch turned on.
    await expect(rail(page, "beta").getByText("inactive", { exact: true })).toBeVisible();

    // The other ghostrail is untouched.
    await expect(watchBox(page, "alpha")).toBeChecked();

    // Untick it again and confirm that value survives a reload too.
    await setWatch(page, "beta", false);
    await page.reload();
    await expect(watchBox(page, "beta")).not.toBeChecked();
  } finally {
    // Leave the fixture as the spec describes it, so this file can run again.
    await page.reload();
    await setWatch(page, "beta", false);
    await setWatch(page, "alpha", true);
  }
});

test("keeps expanded rows expanded, and their PR status visible, across the background poll", async ({
  page,
}) => {
  // One background poll is 10s, and this waits for two of them.
  test.setTimeout(POLL_MS * 6 + 30_000);

  let polls = 0;
  page.on("response", (response) => {
    if (response.url().includes("/api/ghostrails")) polls += 1;
  });

  await page.goto("/");

  // Expand the merged-PR run and the open-PR run.
  await twirl(page, "Ship the merged one").click();
  await twirl(page, "Waiting on CI").click();

  await expect(twirl(page, "Ship the merged one")).toHaveAttribute("aria-expanded", "true");
  await expect(twirl(page, "Waiting on CI")).toHaveAttribute("aria-expanded", "true");

  // Both panels have their detail and their PR status on screen before the poll.
  await expect(rail(page, "alpha").getByText("gr/tj-100")).toBeVisible();
  await expect(rail(page, "alpha").getByText("gr/tj-101")).toBeVisible();
  await expect(
    rail(page, "alpha")
      .getByText(/merged/i)
      .first(),
  ).toBeVisible();
  await expect(rail(page, "alpha").getByText("ci", { exact: true })).toBeVisible();

  // Let the page refresh itself twice, with no reload and no re-click. Two
  // polls means the re-render from the first one has certainly landed.
  const before = polls;
  await expect
    .poll(() => polls, { timeout: POLL_MS * 4, intervals: [250] })
    .toBeGreaterThanOrEqual(before + 2);

  // Spec: every expanded row stays expanded across the poll...
  await expect(twirl(page, "Ship the merged one")).toHaveAttribute("aria-expanded", "true");
  await expect(twirl(page, "Waiting on CI")).toHaveAttribute("aria-expanded", "true");
  await expect(rail(page, "alpha").getByText("gr/tj-100")).toBeVisible();
  await expect(rail(page, "alpha").getByText("gr/tj-101")).toBeVisible();

  // ...and the PR status already fetched for those rows stays visible.
  await expect(
    rail(page, "alpha")
      .getByText(/merged/i)
      .first(),
  ).toBeVisible();
  await expect(rail(page, "alpha").getByText("build", { exact: true })).toBeVisible();
  await expect(rail(page, "alpha").getByText("ci", { exact: true })).toBeVisible();

  // The rows that were never expanded still show no detail panel.
  await expect(rail(page, "alpha").getByText("gr/tj-102")).toHaveCount(0);
});

test("renders a run's error and comment as text, injecting no element into the page", async ({
  page,
}) => {
  await page.goto("/");

  const errorText = "gate step 'test' failed: 3 assertions did not hold";
  const commentText = "The branch already carried this change.";

  await twirl(page, "The one that failed").click();
  await twirl(page, "Nothing to do").click();

  for (const value of [errorText, commentText]) {
    // The characters are on screen, as characters. An error appears twice now,
    // once on the summary line and once in the panel (TJ-1676), so the claim is
    // that every holder is text, not that there is exactly one of them.
    const holders = page.getByText(value, { exact: true });
    expect(await holders.count()).toBeGreaterThan(0);

    const total = await holders.count();
    for (let i = 0; i < total; i++) {
      const holder = holders.nth(i);
      await expect(holder).toBeVisible();
      await expect(holder).toHaveText(value);

      // Nothing in that run text became an element: the holder's text is one
      // text node, with no child elements parsed out of it.
      await expect.poll(async () => holder.evaluate((node) => node.childElementCount)).toBe(0);
      await expect.poll(async () => holder.evaluate((node) => node.textContent)).toBe(value);
    }
  }
});

test("loads and runs with no uncaught page error and no failed request", async ({ page }) => {
  test.setTimeout(POLL_MS * 4 + 30_000);

  const pageErrors: string[] = [];
  const failedRequests: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(`${error.name}: ${error.message}`));
  page.on("requestfailed", (request) =>
    failedRequests.push(`${request.method()} ${request.url()} :: ${request.failure()?.errorText}`),
  );

  let polls = 0;
  page.on("response", (response) => {
    if (response.url().includes("/api/ghostrails")) polls += 1;
  });

  await page.goto("/");

  // A normal load-and-interact session: expand rows in both ghostrails,
  // collapse one, tick and untick a watch box, and sit through a poll.
  await twirl(page, "Ship the merged one").click();
  await twirl(page, "Blocked on a question").click();
  await expect(rail(page, "alpha").getByText("gr/tj-100")).toBeVisible();
  await expect(rail(page, "beta").getByText("Which database should this use?")).toBeVisible();

  await twirl(page, "Blocked on a question").click();
  await expect(twirl(page, "Blocked on a question")).toHaveAttribute("aria-expanded", "false");

  await setWatch(page, "beta", true);
  await setWatch(page, "beta", false);

  const before = polls;
  await expect
    .poll(() => polls, { timeout: POLL_MS * 3, intervals: [250] })
    .toBeGreaterThanOrEqual(before + 1);

  expect(pageErrors).toEqual([]);
  expect(failedRequests).toEqual([]);
});

test("shows no detail panel for a row that was never expanded", async ({ page }) => {
  await page.goto("/");

  // Nothing from any panel is on screen on a fresh load.
  for (const branch of ["gr/tj-100", "gr/tj-101", "gr/tj-102"]) {
    await expect(page.getByText(branch)).toHaveCount(0);
  }
  await expect(page.getByText("Which database should this use?")).toHaveCount(0);

  // Every twirl reports itself as collapsed.
  for (const title of [
    "Ship the merged one",
    "Waiting on CI",
    "The one that failed",
    "Nothing to do",
    "Blocked on a question",
  ]) {
    await expect(twirl(page, title)).toHaveAttribute("aria-expanded", "false");
  }
});

test("a collapsed row shows no detail panel and no twirl that still looks open", async ({
  page,
}) => {
  await page.goto("/");

  const target = twirl(page, "Ship the merged one");
  // A twirl on a row that is never touched, used as the collapsed reference.
  const control = twirl(page, "Nothing to do");

  await target.click();
  await expect(target).toHaveAttribute("aria-expanded", "true");
  await expect(rail(page, "alpha").getByText("gr/tj-100")).toBeVisible();
  await expect(page.getByText("Rewired the thing and added a regression test.")).toBeVisible();
  await expect(page.getByText("$0.4211")).toBeVisible();
  // While it is open the twirl does not look like the untouched one.
  await expect.poll(() => looksAlike(target, control)).toBe(false);

  await target.click();

  // Spec (must not): no detail panel for the collapsed row.
  await expect(rail(page, "alpha").getByText("gr/tj-100")).toHaveCount(0);
  await expect(page.getByText("Rewired the thing and added a regression test.")).toHaveCount(0);
  await expect(page.getByText("$0.4211")).toHaveCount(0);

  // Spec (must not): the twirl must not be left looking open. It reports
  // itself as collapsed, and it looks the same as a twirl that was never
  // opened.
  await expect(target).toHaveAttribute("aria-expanded", "false");
  await expect.poll(() => looksAlike(target, control)).toBe(true);
});

test("a failed run shows why it failed without expanding it (TJ-1676)", async ({ page }) => {
  await page.goto("/");

  const errorText = "gate step 'test' failed: 3 assertions did not hold";
  const row = page.getByRole("row").filter({ hasText: "The one that failed" });

  // No twirl clicked: the reason is on the summary line itself, because the
  // detail panel is a click nobody thinks to make.
  await expect(row.getByText(errorText, { exact: true })).toBeVisible();
});

test("renders with the ghostrail.dev nocturnal theme and bundled offline fonts (TJ-2301)", async ({
  page,
}) => {
  await page.goto("/");
  await expect(rail(page, "alpha")).toBeVisible();

  const styles = await page.evaluate(async () => {
    const view = globalThis as unknown as {
      document: {
        body: object;
        fonts: {
          ready: Promise<unknown>;
          [Symbol.iterator](): Iterator<{ status: string; family: string }>;
        };
        querySelector(sel: string): { getAttribute(name: string): string | null } | null;
      };
      getComputedStyle(node: object): { backgroundColor: string; color: string };
    };
    await view.document.fonts.ready;
    const loaded = [...view.document.fonts]
      .filter((f) => f.status === "loaded")
      .map((f) => f.family);
    const bodyBg = view.getComputedStyle(view.document.body).backgroundColor;
    const itemCell = view.document.querySelector("table.runs tbody tr td:nth-child(3)");
    const itemColor = itemCell ? view.getComputedStyle(itemCell).color : "";
    const iconHref = view.document.querySelector('link[rel="icon"]')?.getAttribute("href") ?? "";
    return { loaded, bodyBg, itemColor, iconHref };
  });

  expect(styles.bodyBg).toBe("rgb(11, 16, 38)");
  expect(styles.itemColor).toBe("rgb(244, 241, 234)");
  expect(styles.iconHref).toMatch(/^data:image\/svg\+xml,/);
  expect(styles.loaded.join(" ")).toContain("Bricolage Grotesque");
  expect(styles.loaded.join(" ")).toContain("Onest");
  expect(styles.loaded.join(" ")).toContain("JetBrains Mono");
  await expect(page.locator("header.departure-bar svg.ghost-mark")).toBeVisible();
});
