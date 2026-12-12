import { type Locator, type Page, expect, test } from "@playwright/test";

/**
 * Board page: stats strip, runs table, and the per-run detail panel.
 *
 * Written black-box from `.testbotpro/specs/boardPage.md`. Every assertion
 * below comes from that spec's acceptance criteria and its Must / Must not
 * bullets, not from what the page happens to render. Locators were discovered
 * by driving the running page; the oracle was not.
 *
 * The run/pause checkbox and the control-less board on port 5097 are covered
 * elsewhere (e2e/board-control.spec.ts).
 */

/**
 * The five fixed runs the spec says this board serves.
 *
 * `state` here is what the summary table's State cell shows, which is not
 * always the run's own recorded state: once a run's PR resolves to merged or
 * closed, the cell shows that instead (TJ-1653). TJ-100 recorded `done` and
 * its PR 53 is merged, so its cell reads "merged".
 */
const RUNS = {
  merged: { item: "TJ-100", title: "Ship the merged one", state: "merged", backend: "container" },
  waiting: { item: "TJ-101", title: "Waiting on CI", state: "done", backend: "local-worktree" },
  failed: { item: "TJ-102", title: "The one that failed", state: "failed", backend: "container" },
  noop: { item: "TJ-103", title: "Nothing to do", state: "noop", backend: "container" },
  going: { item: "TJ-104", title: "Still going", state: null, backend: "container" },
} as const;

const ALL_TITLES = Object.values(RUNS).map((r) => r.title);

/** The summary row for a run, found by the item it is working on. */
function runRow(page: Page, title: string): Locator {
  return page.getByRole("row").filter({ hasText: title });
}

/** A run's detail panel: the row that immediately follows its summary row. */
function panelFor(page: Page, title: string): Locator {
  return runRow(page, title).locator("xpath=following-sibling::tr[1]");
}

/** The twirl control on a run's summary row. */
function twirlFor(page: Page, title: string): Locator {
  return runRow(page, title).getByRole("button");
}

/** Index of a column in the runs table, by its header label. */
async function columnIndex(page: Page, header: string): Promise<number> {
  const texts = await page.getByRole("columnheader").allTextContents();
  const index = texts.findIndex((t) => t.trim().toLowerCase() === header.toLowerCase());
  expect(
    index,
    `runs table has a "${header}" column (headers: ${JSON.stringify(texts)})`,
  ).toBeGreaterThanOrEqual(0);
  return index;
}

/** One cell of a run's summary row, by column header. */
async function cell(page: Page, title: string, header: string): Promise<Locator> {
  return runRow(page, title)
    .getByRole("cell")
    .nth(await columnIndex(page, header));
}

/**
 * Whether a twirl still *looks* open: it is marked open, reports itself
 * expanded, or is still rotated away from its collapsed rendering. Undefined
 * when the read raced a re-render.
 *
 * The board rebuilds its table on its poll, which detaches the node a locator
 * has already resolved, and `getComputedStyle` on a detached node reports every
 * property as "". That is neither "none" nor the identity matrix, so left
 * alone it reads as a rotation and reports a collapsed twirl as open. Say "could
 * not tell" instead of guessing, and let the caller look again.
 */
async function twirlLooksOpen(twirl: Locator): Promise<boolean | undefined> {
  return twirl.evaluate((el) => {
    // Off the document there is no rendering to read, only "" for every
    // property. Anything computed from that would be fiction.
    if (!el.isConnected) return undefined;
    const marked = el.className.split(/\s+/).includes("open");
    const expanded = el.getAttribute("aria-expanded") === "true";
    // `getComputedStyle` is a browser global; this callback runs in the page.
    const view = globalThis as unknown as {
      getComputedStyle(node: typeof el): { transform: string };
    };
    const transform = view.getComputedStyle(el).transform;
    const rotated = transform !== "none" && transform !== "matrix(1, 0, 0, 1, 0, 0)";
    return marked || expanded || rotated;
  });
}

/**
 * `twirlLooksOpen`, retried past reads that raced a re-render.
 *
 * Only the unreadable case is retried: the value this returns is a real
 * reading of an attached node, so a caller can still snapshot it and assert on
 * it exactly as before.
 */
async function settledTwirlLook(twirl: Locator): Promise<boolean> {
  let look: boolean | undefined;
  await expect
    .poll(
      async () => {
        look = await twirlLooksOpen(twirl);
        return look !== undefined;
      },
      { message: "the twirl was read off a node still in the document" },
    )
    .toBe(true);
  // The poll returns only once `look` came off an attached node.
  return look as boolean;
}

/**
 * The line reporting a PR's live state: the whole line, not the label inside
 * it, so its text carries the state as well as the words "PR state".
 */
function prStateLine(panel: Locator): Locator {
  return panel.getByText(/PR state/i).locator("xpath=ancestor-or-self::div[1]");
}

async function expand(page: Page, title: string): Promise<Locator> {
  await twirlFor(page, title).click();
  const panel = panelFor(page, title);
  await expect(panel).toBeVisible();
  return panel;
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  // The table renders client side; wait for the rows before asserting.
  await expect(runRow(page, RUNS.merged.title)).toBeVisible();
});

test("the stats strip shows 5 runs, a 50% success rate and 2 PRs", async ({ page }) => {
  await expect(page.getByText(/^5\s*runs$/i)).toBeVisible();
  await expect(page.getByText(/^50%\s*success$/i)).toBeVisible();
  await expect(page.getByText(/^2\s*PRs?$/i)).toBeVisible();
});

test("the runs table carries a row per run with every summary column", async ({ page }) => {
  // One summary row per run, five runs.
  for (const title of ALL_TITLES) {
    await expect(runRow(page, title), `a row for "${title}"`).toHaveCount(1);
  }

  const expected = [
    { run: RUNS.merged, pr: "53", gated: true },
    { run: RUNS.waiting, pr: "101", gated: true },
    { run: RUNS.failed, pr: null, gated: true },
    { run: RUNS.noop, pr: null, gated: false },
    { run: RUNS.going, pr: null, gated: false },
  ];

  for (const { run, pr, gated } of expected) {
    const row = runRow(page, run.title);
    await expect(row, `${run.item} row is visible`).toBeVisible();

    // The run id.
    const idText = ((await (await cell(page, run.title, "Run")).textContent()) ?? "").trim();
    expect(idText, `${run.item} row carries a run id`).not.toBe("");

    // The item.
    await expect(
      await cell(page, run.title, "Item"),
      `${run.item} row carries the item`,
    ).toContainText(run.title);

    // The state, and the backend.
    if (run.state !== null) {
      await expect(await cell(page, run.title, "State"), `${run.item} row shows state`).toHaveText(
        new RegExp(run.state, "i"),
      );
    }
    await expect(
      await cell(page, run.title, "Backend"),
      `${run.item} row shows backend`,
    ).toContainText(run.backend);

    // Gate marks for the runs the spec gives gate steps.
    if (gated) {
      const gateText = ((await (await cell(page, run.title, "Gate")).textContent()) ?? "").trim();
      expect(gateText, `${run.item} row carries gate marks`).not.toBe("");
    }

    // The PR.
    const prCell = await cell(page, run.title, "PR");
    if (pr) {
      await expect(prCell, `${run.item} row shows PR #${pr}`).toContainText(pr);
    } else {
      await expect(prCell.getByRole("link"), `${run.item} opened no PR, so no PR link`).toHaveCount(
        0,
      );
    }

    // When it started.
    const whenText = ((await (await cell(page, run.title, "When")).textContent()) ?? "").trim();
    expect(whenText, `${run.item} row says when it started`).not.toBe("");
  }
});

test("a run whose PR merged shows merged in the summary table, not done (TJ-1653)", async ({
  page,
}) => {
  // The run itself recorded `done`; the live PR state is what the cell shows.
  await expect(await cell(page, RUNS.merged.title, "State")).toHaveText(/^merged$/i);
  await expect(await cell(page, RUNS.merged.title, "State")).not.toHaveText(/done/i);

  // A run whose PR is still open keeps showing the run's own state.
  await expect(await cell(page, RUNS.waiting.title, "State")).toHaveText(/^done$/i);
});

test("the item links to the tracker issue when the run has one (TJ-1653)", async ({ page }) => {
  const link = (await cell(page, RUNS.merged.title, "Item")).getByRole("link");
  await expect(link, "the item is a link").toHaveCount(1);
  await expect(link).toHaveAttribute("href", /linear\.app\/.*TJ-100/);
  await expect(link).toHaveText(RUNS.merged.title);

  // A run with no url stays plain text, not an empty link.
  await expect(
    (await cell(page, RUNS.failed.title, "Item")).getByRole("link"),
    "a run with no url gets no item link",
  ).toHaveCount(0);
});

test("every link the board renders opens in a new tab (TJ-1653)", async ({ page }) => {
  await expand(page, RUNS.merged.title);
  const anchors = page.locator("a[href]");
  const count = await anchors.count();
  expect(count, "the board renders at least one link").toBeGreaterThan(0);
  for (let i = 0; i < count; i++) {
    const a = anchors.nth(i);
    await expect(a, `link ${i} opens in a new tab`).toHaveAttribute("target", "_blank");
    await expect(a, `link ${i} does not hand over window.opener`).toHaveAttribute(
      "rel",
      /noopener/,
    );
  }
});

test("the run with no recorded state shows as in progress", async ({ page }) => {
  const stateCell = await cell(page, RUNS.going.title, "State");
  await expect(stateCell).toHaveText(/in[\s_-]?progress/i);
});

test("every row has a twirl that expands and collapses its panel", async ({ page }) => {
  for (const title of ALL_TITLES) {
    await expect(twirlFor(page, title), `${title} has a twirl`).toHaveCount(1);
    await expect(panelFor(page, title), `${title} starts collapsed`).toBeHidden();
  }

  for (const title of ALL_TITLES) {
    await twirlFor(page, title).click();
    await expect(panelFor(page, title), `${title} expands`).toBeVisible();
    await twirlFor(page, title).click();
    await expect(panelFor(page, title), `${title} collapses`).toBeHidden();
  }
});

test("more than one row can be open at once", async ({ page }) => {
  await expand(page, RUNS.merged.title);
  await expand(page, RUNS.failed.title);
  await expand(page, RUNS.going.title);

  await expect(panelFor(page, RUNS.merged.title)).toBeVisible();
  await expect(panelFor(page, RUNS.failed.title)).toBeVisible();
  await expect(panelFor(page, RUNS.going.title)).toBeVisible();
  // The rows nobody twirled stay shut.
  await expect(panelFor(page, RUNS.waiting.title)).toBeHidden();
  await expect(panelFor(page, RUNS.noop.title)).toBeHidden();
});

test("a row that has not been expanded shows no detail panel", async ({ page }) => {
  for (const title of ALL_TITLES) {
    await expect(panelFor(page, title), `${title} shows no panel unexpanded`).toBeHidden();
  }

  // Opening one row must not open any of the others.
  await expand(page, RUNS.waiting.title);
  for (const title of ALL_TITLES.filter((t) => t !== RUNS.waiting.title)) {
    await expect(panelFor(page, title), `${title} stays shut`).toBeHidden();
  }
});

test("a collapsed row does not leave its twirl looking open", async ({ page }) => {
  for (const title of ALL_TITLES) {
    const twirl = twirlFor(page, title);
    expect(await settledTwirlLook(twirl), `${title} twirl starts closed`).toBe(false);
    await twirl.click();
    await expect(panelFor(page, title)).toBeVisible();
    await twirl.click();
    await expect(panelFor(page, title)).toBeHidden();
    // The twirl animates back, so poll rather than snapshot: it must settle
    // into a rendering that no longer reads as open.
    await expect
      .poll(() => twirlLooksOpen(twirl), {
        message: `${title} twirl stops looking open once collapsed`,
      })
      .toBe(false);
  }
});

test("the merged run's panel shows what it recorded", async ({ page }) => {
  const panel = await expand(page, RUNS.merged.title);

  await expect(panel, "the item").toContainText(RUNS.merged.item);
  await expect(panel, "the branch").toContainText("gr/tj-100");
  await expect(panel, "the cost").toContainText("0.4211");
  await expect(panel, "tokens in").toContainText("5000");
  await expect(panel, "tokens out").toContainText("900");

  const lint = panel.getByRole("row").filter({ hasText: "lint" });
  await expect(lint, "lint gate step").toHaveCount(1);
  await expect(lint, "lint passed").toContainText(/pass/i);
  await expect(lint, "lint took 300ms").toContainText("300ms");

  const gateTest = panel.getByRole("row").filter({ hasText: "test" });
  await expect(gateTest, "test gate step").toHaveCount(1);
  await expect(gateTest, "test passed").toContainText(/pass/i);
  await expect(gateTest, "test took 4200ms").toContainText("4200ms");

  await expect(panel, "the comment").toContainText(
    "Rewired the thing and added a regression test.",
  );
});

test("the failed run's panel shows its failed gate step and its error", async ({ page }) => {
  const panel = await expand(page, RUNS.failed.title);

  await expect(panel, "the item").toContainText(RUNS.failed.item);
  await expect(panel, "the branch").toContainText("gr/tj-102");

  const lint = panel.getByRole("row").filter({ hasText: "lint" });
  await expect(lint, "lint passed").toContainText(/pass/i);
  await expect(lint, "lint has a duration").toContainText(/\d+\s*ms/i);

  const gateTest = panel.getByRole("row").filter({ hasText: "test" });
  await expect(gateTest, "test failed").toContainText(/fail/i);
  await expect(gateTest, "test exited 1").toContainText("1");
  await expect(gateTest, "test has a duration").toContainText(/\d+\s*ms/i);

  await expect(panel, "the error text").toContainText(
    "gate step 'test' failed: 3 assertions did not hold",
  );
});

test("the noop run's panel shows its comment", async ({ page }) => {
  const panel = await expand(page, RUNS.noop.title);
  await expect(panel).toContainText(RUNS.noop.item);
  await expect(panel).toContainText("The branch already carried this change.");
});

test("the waiting run's panel shows its gate step, branch and comment", async ({ page }) => {
  const panel = await expand(page, RUNS.waiting.title);
  await expect(panel).toContainText(RUNS.waiting.item);
  await expect(panel).toContainText("gr/tj-101");

  const lint = panel.getByRole("row").filter({ hasText: "lint" });
  await expect(lint, "lint gate step").toHaveCount(1);
  await expect(lint, "lint passed").toContainText(/pass/i);
  await expect(lint, "lint has a duration").toContainText(/\d+\s*ms/i);

  await expect(panel).toContainText("Opened for review.");
});

test("the in-progress run's panel shows what it has recorded so far", async ({ page }) => {
  const panel = await expand(page, RUNS.going.title);
  await expect(panel).toContainText(RUNS.going.item);
  await expect(panel).toContainText("gr/tj-104");
});

test("the in-progress run's panel says it is still running, not a dangling 'finished' (TJ-1650)", async ({
  page,
}) => {
  const panel = await expand(page, RUNS.going.title);
  await expect(panel).toContainText(/still running/i);
  await expect(panel).not.toContainText(/,\s*finished\b/i);
});

test("a merged PR shows as merged, with its CI check", async ({ page }) => {
  const panel = await expand(page, RUNS.merged.title);

  const prState = prStateLine(panel);
  await expect(prState, "the PR's live state").toBeVisible({ timeout: 15000 });
  await expect(prState, "PR 53 reports merged").toContainText(/merged/i);

  const check = panel.getByRole("listitem").filter({ hasText: "build" });
  await expect(check, "one line for the build check").toHaveCount(1);
  await expect(check, "build concluded success").toContainText(/success/i);
});

test("an open PR shows as open, with its CI check's status", async ({ page }) => {
  const panel = await expand(page, RUNS.waiting.title);

  const prState = prStateLine(panel);
  await expect(prState, "the PR's live state").toBeVisible({ timeout: 15000 });
  await expect(prState, "PR 101 reports open").toContainText(/open/i);

  const check = panel.getByRole("listitem").filter({ hasText: "ci" });
  await expect(check, "one line for the ci check").toHaveCount(1);
  // The fixture reports in_progress on a session's first lookup and success
  // after that; either is a status or conclusion for the named check.
  await expect(check, "ci names a status or a conclusion").toContainText(
    /in[\s_-]?progress|success/i,
  );
});

test("the PR link and the CI check link are real links with an href", async ({ page }) => {
  const panel = await expand(page, RUNS.merged.title);

  const prLink = panel.getByRole("link").filter({ hasText: "53" });
  await expect(prLink, "a link to PR 53").toHaveCount(1);
  await expect(prLink).toHaveAttribute("href", /^https?:\/\/.+53/);

  const checkLink = panel.getByRole("link", { name: "build" });
  await expect(checkLink, "a link for the build check").toBeVisible({ timeout: 15000 });
  await expect(checkLink).toHaveAttribute("href", /^https?:\/\/\S+/);
});

test("the artifact is a real link that downloads the artifact's bytes", async ({
  page,
  request,
}) => {
  const panel = await expand(page, RUNS.merged.title);

  const artifact = panel.getByRole("link", { name: "transcript.txt" });
  await expect(artifact, "a link for transcript.txt").toHaveCount(1);

  const href = await artifact.getAttribute("href");
  expect(href, "the artifact link has an href").toBeTruthy();

  const resolved = new URL(href as string, page.url());
  expect(resolved.origin, "the artifact link points at the board itself").toBe(
    new URL(page.url()).origin,
  );
  expect(resolved.pathname, "the artifact link points at the board's artifact route").toMatch(
    /artifact/i,
  );

  const response = await request.get(resolved.toString());
  expect(response.status(), `GET ${resolved.pathname}`).toBe(200);
  const body = await response.body();
  expect(body.length, "the artifact route returns the artifact's bytes").toBeGreaterThan(0);
});

test("a run that never opened a PR shows no CI or PR-state line", async ({ page }) => {
  for (const run of [RUNS.failed, RUNS.noop, RUNS.going]) {
    const panel = await expand(page, run.title);
    // Give any PR lookup the page might make time to land before asserting
    // that nothing about a PR appears.
    await page.waitForTimeout(1500);
    await expect(panel.getByText(/PR state/i), `${run.item} shows no PR-state line`).toHaveCount(0);
    await expect(panel.getByText(/CI check/i), `${run.item} shows no CI check line`).toHaveCount(0);
    await expect(panel.getByText(/^PR\b/i), `${run.item} shows no PR line at all`).toHaveCount(0);
  }
});

test("renders with the ghostrail.dev nocturnal theme and bundled offline fonts (TJ-2301)", async ({
  page,
}) => {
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
      getComputedStyle(node: object): { backgroundColor: string };
    };
    await view.document.fonts.ready;
    const loaded = [...view.document.fonts]
      .filter((f) => f.status === "loaded")
      .map((f) => f.family);
    const bodyBg = view.getComputedStyle(view.document.body).backgroundColor;
    const iconHref = view.document.querySelector('link[rel="icon"]')?.getAttribute("href") ?? "";
    return { loaded, bodyBg, iconHref };
  });

  expect(styles.bodyBg).toBe("rgb(11, 16, 38)");
  expect(styles.iconHref).toMatch(/^data:image\/svg\+xml,/);
  expect(styles.loaded.join(" ")).toContain("Bricolage Grotesque");
  expect(styles.loaded.join(" ")).toContain("Onest");
  expect(styles.loaded.join(" ")).toContain("JetBrains Mono");
  await expect(page.locator("header.departure-bar svg.ghost-mark")).toBeVisible();
});
