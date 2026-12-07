import { defineConfig, devices } from "@playwright/test";

/**
 * Browser specs for the pages ghostrail serves.
 *
 * The board and the dashboard both ship as one inline HTML string with all
 * their behavior in a single script block, so nothing about them is importable
 * and the unit tests can only reach them through a DOM stub. These specs drive
 * the real pages in a real engine, which is the only way to cover the click
 * handling, the polls, and whether any of it throws (TJ-1642, TJ-1646).
 *
 * Two fixtures, one per page, each serving the shipped server over fixed data
 * so a run needs no `gh`, no GitHub and no state directory. A project per page
 * points its specs at the right one; the board's own specs reach its
 * second, control-less board by absolute URL, since that is a different server
 * rather than a different page.
 */
const DASHBOARD_PORT = Number(process.env.FIXTURE_PORT ?? 5099);
const BOARD_PORT = Number(process.env.BOARD_FIXTURE_PORT ?? 5098);

export default defineConfig({
  testDir: "./e2e",
  // Serial, against shared fixture servers. The specs mutate state those
  // servers hold (a watch flag, a run/pause flag, and the timing behind PR
  // 101's check), so overlapping workers would read each other's.
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? "line" : "list",
  use: { trace: "on-first-retry" },
  projects: [
    {
      name: "dashboard",
      // Anchored on the separator: an unanchored /board-/ also matches
      // "dashboard-...", since "dashboard" ends in "board".
      testMatch: /[\\/]dashboard-[^\\/]*\.spec\.ts$/,
      use: { ...devices["Desktop Chrome"], baseURL: `http://127.0.0.1:${DASHBOARD_PORT}` },
    },
    {
      name: "board",
      testMatch: /[\\/]board-[^\\/]*\.spec\.ts$/,
      use: { ...devices["Desktop Chrome"], baseURL: `http://127.0.0.1:${BOARD_PORT}` },
    },
    {
      name: "website",
      testMatch: /[\\/]website\.spec\.ts$/,
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  // One command for every fixture, built first. Both fixtures import the
  // compiled server, so a spec can never pass against a stale `dist`, and one
  // process means the build cannot race a second entry that skipped it. The URL
  // below is the last server to bind, so it answering means they all have.
  webServer: {
    command: "pnpm build && node e2e/fixtures.mjs",
    url: `http://127.0.0.1:${DASHBOARD_PORT}/`,
    reuseExistingServer: false,
    stdout: "pipe",
  },
});
