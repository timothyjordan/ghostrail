import { type Locator, type Page, expect, test } from "@playwright/test";

/**
 * Browser coverage for the cross-ghostrail dashboard page, written against
 * `.testbotpro/specs/dashboardPage.md` only. The oracle is the spec and the
 * fixed data it describes, never the page's own markup.
 *
 * The tests in this file run in declaration order in a single worker. The
 * fixture serves PR 101's check as `in_progress` on the FIRST lookup and
 * `success` on every lookup after it, so the live-refresh test has to be the
 * test that makes that first lookup. `mode: "default"` turns off the config's
 * `fullyParallel` for this file so the order below is the order that runs.
 */
test.describe.configure({ mode: "default" });

/** The item titles the spec gives for the fixed data. */
const ALPHA_MERGED = "Ship the merged one"; // TJ-100, PR 53, merged
const ALPHA_WAITING = "Waiting on CI"; // TJ-101, PR 101, open
const ALPHA_FAILED = "The one that failed"; // TJ-102, no PR
const ALPHA_NOOP = "Nothing to do"; // TJ-103, no PR
const ALPHA_GOING = "Still going"; // TJ-104, no PR, no finishedAt
const BETA_BLOCKED = "Blocked on a question"; // TJ-200, no PR

/** The summary row for a run, found by the item text the spec says it shows. */
function runRow(page: Page, item: string): Locator {
  return page.getByRole("row").filter({ hasText: item });
}

/** The twirl control the spec says every run row carries. */
function twirl(page: Page, item: string): Locator {
  return runRow(page, item).getByRole("button");
}

/** The detail panel the spec says expands *below* the run's row. */
function panel(page: Page, item: string): Locator {
  return runRow(page, item).locator("xpath=following-sibling::tr[1]");
}

/** The summary table of the ghostrail that owns the given run. */
function summaryTable(page: Page, item: string): Locator {
  return page
    .getByRole("table")
    .filter({ has: page.getByRole("cell", { name: item, exact: true }) });
}

async function expand(page: Page, item: string): Promise<void> {
  const control = twirl(page, item);
  await expect(control).toHaveAttribute("aria-expanded", "false");
  await control.click();
  await expect(control).toHaveAttribute("aria-expanded", "true");
}

/** Index of the column whose header matches, so cells can be read by column. */
async function columnIndex(table: Locator, header: RegExp): Promise<number> {
  const headers = (await table.getByRole("columnheader").allTextContents()).map((h) => h.trim());
  const index = headers.findIndex((h) => header.test(h));
  expect(index, `summary table has a ${header} column`).toBeGreaterThanOrEqual(0);
  return index;
}

function cell(row: Locator, index: number): Locator {
  return row.getByRole("cell").nth(index);
}

/** The marks in a row's gate column, one per gate step the run recorded. */
async function gateMarks(page: Page, item: string, index: number): Promise<string[]> {
  const text = (await cell(runRow(page, item), index).innerText()).trim();
  return [...text].filter((c) => c.trim() !== "");
}

test("PR 101's CI check starts in progress and reaches its conclusion on the page's own poll", async ({
  page,
}) => {
  // The page polls on its own schedule, so this test waits rather than reloads.
  test.setTimeout(120_000);

  await page.goto("/");
  // A value the page cannot survive a reload with, so the assertions below can
  // prove the refresh happened without one.
  await page.evaluate(() => {
    (globalThis as unknown as { __noReload?: number }).__noReload = 1;
  });

  await expand(page, ALPHA_WAITING);
  const detail = panel(page, ALPHA_WAITING);

  // Spec: a run that opened a PR shows the PR's live state. PR 101 is open.
  await expect(detail).toContainText(/PR state:?\s*open/i);

  // Spec: one line per CI check, naming the check and its status or conclusion.
  const checks = detail.getByRole("listitem").filter({ hasText: "ci" });
  await expect(checks).toHaveCount(1);
  await expect(checks).toContainText(/in[_ ]progress/i);

  // Spec: it must reach its concluded state later, with no reload and no
  // re-click. Nothing below touches the twirl or navigates.
  await expect(checks).toContainText(/success/i, { timeout: 90_000 });

  await expect(twirl(page, ALPHA_WAITING)).toHaveAttribute("aria-expanded", "true");
  expect(
    await page.evaluate(() => (globalThis as unknown as { __noReload?: number }).__noReload),
    "the page never reloaded",
  ).toBe(1);
});

test("alpha renders a summary table of its five runs, with a column per run", async ({ page }) => {
  await page.goto("/");
  const table = summaryTable(page, ALPHA_MERGED);
  await expect(table).toBeVisible();

  // Spec: run id, item, state, backend, gate marks, PR, and when.
  const headers = (await table.getByRole("columnheader").allTextContents())
    .map((h) => h.trim())
    .filter((h) => h !== "");
  expect(headers).toHaveLength(7);
  for (const [i, expected] of [
    /^run/i,
    /^item/i,
    /^state/i,
    /^backend/i,
    /^gate/i,
    /^pr/i,
    /^when/i,
  ].entries()) {
    expect(headers[i]).toMatch(expected);
  }

  // Spec: a table, not a bullet list.
  for (const item of [ALPHA_MERGED, ALPHA_WAITING, ALPHA_FAILED, ALPHA_NOOP, ALPHA_GOING]) {
    await expect(page.getByRole("listitem").filter({ hasText: item })).toHaveCount(0);
    await expect(runRow(page, item)).toHaveCount(1);
  }
  // Header row plus the five runs, and nothing expanded.
  await expect(table.getByRole("row")).toHaveCount(6);

  const runId = await columnIndex(table, /^run/i);
  const item = await columnIndex(table, /^item/i);
  const state = await columnIndex(table, /^state/i);
  const backend = await columnIndex(table, /^backend/i);
  const gate = await columnIndex(table, /^gate/i);
  const pr = await columnIndex(table, /^pr/i);
  const when = await columnIndex(table, /^when/i);

  const expectations = [
    { title: ALPHA_MERGED, state: "merged", backend: "container", pr: "53" },
    { title: ALPHA_WAITING, state: "done", pr: "101" },
    { title: ALPHA_FAILED, state: "failed", backend: "container" },
    { title: ALPHA_NOOP, state: "noop", backend: "container" },
    { title: ALPHA_GOING, state: "in-progress", backend: "container" },
  ];

  for (const expected of expectations) {
    const row = runRow(page, expected.title);
    expect(await row.getByRole("cell").count()).toBeGreaterThanOrEqual(7);
    await expect(cell(row, runId)).not.toBeEmpty();
    // Contains, not equals: a failed row also carries its reason under the
    // title on the summary line now (TJ-1676).
    await expect(cell(row, item)).toContainText(expected.title);
    await expect(cell(row, state)).toHaveText(expected.state);
    if (expected.backend) await expect(cell(row, backend)).toHaveText(expected.backend);
    await expect(cell(row, when)).not.toBeEmpty();
    if (expected.pr) {
      await expect(cell(row, pr)).toContainText(expected.pr);
    } else {
      await expect(cell(row, pr)).toBeEmpty();
    }
  }

  // Gate marks: one per gate step the run recorded. TJ-100 passed lint and
  // test, TJ-101 passed lint, TJ-102 passed lint and failed test, TJ-103 and
  // TJ-104 ran no gate at all.
  const merged = await gateMarks(page, ALPHA_MERGED, gate);
  expect(merged).toHaveLength(2);
  expect(merged[0]).toBe(merged[1]);

  expect(await gateMarks(page, ALPHA_WAITING, gate)).toHaveLength(1);

  const failed = await gateMarks(page, ALPHA_FAILED, gate);
  expect(failed).toHaveLength(2);
  expect(failed[0], "lint passed, same mark as a pass elsewhere").toBe(merged[0]);
  expect(failed[1], "test failed, a different mark from a pass").not.toBe(failed[0]);

  expect(await gateMarks(page, ALPHA_NOOP, gate)).toHaveLength(0);
  expect(await gateMarks(page, ALPHA_GOING, gate)).toHaveLength(0);
});

test("beta renders a summary table of its one run", async ({ page }) => {
  await page.goto("/");
  const table = summaryTable(page, BETA_BLOCKED);
  await expect(table).toBeVisible();

  const headers = (await table.getByRole("columnheader").allTextContents())
    .map((h) => h.trim())
    .filter((h) => h !== "");
  expect(headers).toHaveLength(7);
  for (const [i, expected] of [
    /^run/i,
    /^item/i,
    /^state/i,
    /^backend/i,
    /^gate/i,
    /^pr/i,
    /^when/i,
  ].entries()) {
    expect(headers[i]).toMatch(expected);
  }

  await expect(page.getByRole("listitem").filter({ hasText: BETA_BLOCKED })).toHaveCount(0);
  // Header row plus the single run.
  await expect(table.getByRole("row")).toHaveCount(2);

  const row = runRow(page, BETA_BLOCKED);
  await expect(cell(row, await columnIndex(table, /^run/i))).not.toBeEmpty();
  await expect(cell(row, await columnIndex(table, /^item/i))).toHaveText(BETA_BLOCKED);
  await expect(cell(row, await columnIndex(table, /^state/i))).toHaveText("blocked");
  await expect(cell(row, await columnIndex(table, /^when/i))).not.toBeEmpty();
  // TJ-200 never opened a PR.
  await expect(cell(row, await columnIndex(table, /^pr/i))).toBeEmpty();
  await expect(twirl(page, BETA_BLOCKED)).toBeVisible();
});

test("twirling a row open shows what the run recorded, and twirling it closed hides it", async ({
  page,
}) => {
  await page.goto("/");

  // Nothing is expanded until it is clicked.
  await expect(page.getByText("gr/tj-100")).toHaveCount(0);
  await expect(page.getByText("Rewired the thing and added a regression test.")).toHaveCount(0);

  await expand(page, ALPHA_MERGED);
  const detail = panel(page, ALPHA_MERGED);
  await expect(detail).toBeVisible();

  // Spec: item id, branch, backend, cost, token counts.
  await expect(detail).toContainText("TJ-100");
  await expect(detail).toContainText("gr/tj-100");
  await expect(detail).toContainText("container");
  await expect(detail).toContainText("0.4211");
  await expect(detail).toContainText("5000");
  await expect(detail).toContainText("900");

  // Spec: each gate step with its name and pass/fail.
  const lint = detail.getByRole("row").filter({ hasText: "lint" });
  await expect(lint).toHaveCount(1);
  await expect(lint).toContainText(/pass/i);
  await expect(lint).toContainText(/300\s*ms/i);
  const gateTest = detail.getByRole("row").filter({ hasText: "test" });
  await expect(gateTest).toHaveCount(1);
  await expect(gateTest).toContainText(/pass/i);
  await expect(gateTest).toContainText(/4200\s*ms/i);

  // Spec: the completion comment when there is one.
  await expect(detail).toContainText("Rewired the thing and added a regression test.");

  // Spec: clicking the twirl again collapses the panel, and the twirl must not
  // be left looking open.
  await twirl(page, ALPHA_MERGED).click();
  await expect(twirl(page, ALPHA_MERGED)).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByText("gr/tj-100")).toHaveCount(0);
  await expect(page.getByText("Rewired the thing and added a regression test.")).toHaveCount(0);
  await expect(page.getByText("in 5000")).toHaveCount(0);
});

test("an expanded panel shows the error text and the comment the run recorded", async ({
  page,
}) => {
  await page.goto("/");

  await expand(page, ALPHA_FAILED);
  const failed = panel(page, ALPHA_FAILED);
  await expect(failed).toContainText("TJ-102");
  await expect(failed).toContainText("gr/tj-102");
  await expect(failed).toContainText("container");
  await expect(failed.getByRole("row").filter({ hasText: "lint" })).toContainText(/pass/i);
  const gateTest = failed.getByRole("row").filter({ hasText: "test" });
  await expect(gateTest).toContainText(/fail/i);
  await expect(gateTest).toContainText(/fail[^0-9]*1\b/i);
  await expect(failed).toContainText("gate step 'test' failed: 3 assertions did not hold");

  await expand(page, ALPHA_NOOP);
  const noop = panel(page, ALPHA_NOOP);
  await expect(noop).toContainText("TJ-103");
  await expect(noop).toContainText("container");
  await expect(noop).toContainText("The branch already carried this change.");
  // A run that recorded no error shows none.
  await expect(noop).not.toContainText(/error/i);

  await expand(page, BETA_BLOCKED);
  const blocked = panel(page, BETA_BLOCKED);
  await expect(blocked).toContainText("TJ-200");
  await expect(blocked).toContainText("Which database should this use?");
});

test("the in-progress run's panel says it is still running, not a dangling 'finished' (TJ-1650)", async ({
  page,
}) => {
  await page.goto("/");
  await expand(page, ALPHA_GOING);
  const going = panel(page, ALPHA_GOING);
  await expect(going).toContainText("TJ-104");
  await expect(going).toContainText(/still running/i);
  await expect(going).not.toContainText(/,\s*finished\b/i);
});

test("rows in both ghostrails can be expanded at the same time", async ({ page }) => {
  await page.goto("/");

  await expand(page, ALPHA_MERGED);
  await expand(page, ALPHA_FAILED);
  await expand(page, BETA_BLOCKED);

  for (const item of [ALPHA_MERGED, ALPHA_FAILED, BETA_BLOCKED]) {
    await expect(twirl(page, item)).toHaveAttribute("aria-expanded", "true");
    await expect(panel(page, item)).toBeVisible();
  }
  await expect(panel(page, ALPHA_MERGED)).toContainText("TJ-100");
  await expect(panel(page, ALPHA_FAILED)).toContainText("TJ-102");
  await expect(panel(page, BETA_BLOCKED)).toContainText("TJ-200");

  // Collapsing one leaves the others open, in both ghostrails.
  await twirl(page, ALPHA_MERGED).click();
  await expect(twirl(page, ALPHA_MERGED)).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByText("gr/tj-100")).toHaveCount(0);
  await expect(twirl(page, ALPHA_FAILED)).toHaveAttribute("aria-expanded", "true");
  await expect(panel(page, ALPHA_FAILED)).toContainText("TJ-102");
  await expect(twirl(page, BETA_BLOCKED)).toHaveAttribute("aria-expanded", "true");
  await expect(panel(page, BETA_BLOCKED)).toContainText("TJ-200");
});

test("a merged PR shows as merged, with a line per CI check", async ({ page }) => {
  await page.goto("/");
  await expand(page, ALPHA_MERGED);
  const detail = panel(page, ALPHA_MERGED);

  // Spec: PR 53 reports merged.
  await expect(detail).toContainText(/PR state:?\s*merged/i);

  // Spec: one line per CI check, naming the check and its conclusion. PR 53
  // has one check, `build`, concluded `success`.
  const checks = detail.getByRole("listitem").filter({ hasText: "build" });
  await expect(checks).toHaveCount(1);
  await expect(checks).toContainText("build");
  await expect(checks).toContainText(/success/i);

  // The open PR on the same ghostrail reports open, not merged.
  await expand(page, ALPHA_WAITING);
  await expect(panel(page, ALPHA_WAITING)).toContainText(/PR state:?\s*open/i);
  await expect(panel(page, ALPHA_WAITING)).not.toContainText(/merged/i);
});

test("the item links to the tracker issue when the run has one (TJ-1653)", async ({ page }) => {
  await page.goto("/");
  const table = summaryTable(page, ALPHA_MERGED);
  const itemColumn = await columnIndex(table, /item/i);

  const link = cell(runRow(page, ALPHA_MERGED), itemColumn).getByRole("link");
  await expect(link, "the item is a link").toHaveCount(1);
  await expect(link).toHaveAttribute("href", /linear\.app\/.*TJ-100/);

  // A run with no url stays plain text, not an empty link.
  await expect(
    cell(runRow(page, ALPHA_FAILED), itemColumn).getByRole("link"),
    "a run with no url gets no item link",
  ).toHaveCount(0);
});

test("every link that leaves the dashboard opens in a new tab (TJ-1653)", async ({ page }) => {
  await page.goto("/");
  await expand(page, ALPHA_MERGED);
  // The review link is in-app navigation, not a trip off the dashboard, so it
  // keeps the tab and carries its own way back (TJ-1657); every other link
  // here points at a tracker issue, a PR, a CI check, or an artifact.
  const anchors = page.locator("a[href]:not(.review)");
  const count = await anchors.count();
  expect(count, "the dashboard renders at least one link").toBeGreaterThan(0);
  for (let i = 0; i < count; i++) {
    const a = anchors.nth(i);
    await expect(a, `link ${i} opens in a new tab`).toHaveAttribute("target", "_blank");
    await expect(a, `link ${i} does not hand over window.opener`).toHaveAttribute(
      "rel",
      /noopener/,
    );
  }
});

test("the review link stays in the tab it was clicked in (TJ-1657)", async ({ page }) => {
  await page.goto("/");
  const review = page.locator("a.review").first();
  await expect(review).toBeVisible();
  await expect(review).not.toHaveAttribute("target", "_blank");
});

test("the PR, each CI check, and each artifact are real links with an href", async ({ page }) => {
  await page.goto("/");
  await expand(page, ALPHA_MERGED);
  const detail = panel(page, ALPHA_MERGED);
  await expect(detail.getByRole("listitem").filter({ hasText: "build" })).toHaveCount(1);

  const links = await detail.getByRole("link").evaluateAll((els) =>
    els.map((el) => ({
      tag: el.tagName,
      href: el.getAttribute("href"),
      text: (el.textContent ?? "").trim(),
    })),
  );

  const prLink = links.find((l) => (l.href ?? "").includes("/pull/53"));
  expect(prLink, `PR 53 is a link: ${JSON.stringify(links)}`).toBeTruthy();
  expect(prLink?.tag).toBe("A");
  expect(prLink?.href).toBeTruthy();

  const checkLink = links.find((l) => l.text === "build");
  expect(checkLink, `the build check is a link: ${JSON.stringify(links)}`).toBeTruthy();
  expect(checkLink?.tag).toBe("A");
  expect(checkLink?.href).toBeTruthy();

  const artifactLink = links.find((l) => l.text === "transcript.txt");
  expect(
    artifactLink,
    `the transcript.txt artifact is a link: ${JSON.stringify(links)}`,
  ).toBeTruthy();
  expect(artifactLink?.tag).toBe("A");
  expect(artifactLink?.href).toBeTruthy();

  // The check on the open PR is a link too.
  await expand(page, ALPHA_WAITING);
  const waiting = panel(page, ALPHA_WAITING);
  await expect(waiting.getByRole("listitem").filter({ hasText: "ci" })).toHaveCount(1);
  const openLinks = await waiting.getByRole("link").evaluateAll((els) =>
    els.map((el) => ({
      tag: el.tagName,
      href: el.getAttribute("href"),
      text: (el.textContent ?? "").trim(),
    })),
  );
  const openPr = openLinks.find((l) => (l.href ?? "").includes("/pull/101"));
  expect(openPr, `PR 101 is a link: ${JSON.stringify(openLinks)}`).toBeTruthy();
  const ciLink = openLinks.find((l) => l.text === "ci");
  expect(ciLink, `the ci check is a link: ${JSON.stringify(openLinks)}`).toBeTruthy();
  expect(ciLink?.tag).toBe("A");
  expect(ciLink?.href).toBeTruthy();
});

test("a run that never opened a PR shows no CI or PR-state line", async ({ page }) => {
  // Long enough to watch one of the page's background polls go by.
  test.setTimeout(90_000);

  await page.goto("/");
  const noPr = [ALPHA_FAILED, ALPHA_NOOP, BETA_BLOCKED];
  for (const item of noPr) await expand(page, item);

  const assertNoPrLines = async (): Promise<void> => {
    for (const item of noPr) {
      const detail = panel(page, item);
      await expect(detail).toBeVisible();
      await expect(detail).not.toContainText(/pr state/i);
      await expect(detail).not.toContainText(/ci check/i);
      const pulls = await detail
        .getByRole("link")
        .evaluateAll((els) => els.map((el) => el.getAttribute("href") ?? ""));
      expect(pulls.filter((h) => h.includes("/pull/"))).toEqual([]);
    }
  };

  await assertNoPrLines();

  // And still none after the page has polled in the background.
  await page.waitForResponse(
    (response) => response.url().includes("/api/ghostrails") && response.ok(),
    { timeout: 60_000 },
  );
  await expect(panel(page, ALPHA_FAILED)).toContainText("TJ-102");
  await assertNoPrLines();
});
