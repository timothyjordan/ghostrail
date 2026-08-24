import { defineConfig, devices } from "@playwright/test";

/**
 * Browser specs for the pages ghostrail serves.
 *
 * The board and the dashboard both ship as one inline HTML string with all
 * their behavior in a single script block, so nothing about them is importable
 * and the unit tests can only reach them through a DOM stub. These specs drive
 * the real page in a real engine, which is the only way to cover the click
 * handling, the poll, and whether any of it throws (TJ-1642).
 *
 * The server under test is `e2e/fixture-server.mjs`: the shipped dashboard over
 * fixed data, so a run needs no `gh`, no GitHub, and no registered ghostrails.
 */
const PORT = Number(process.env.FIXTURE_PORT ?? 5099);

export default defineConfig({
  testDir: "./e2e",
  // Serial, against one shared fixture server. The specs mutate state the
  // server holds (a watch flag, and the timing that drives PR 101's check
  // reaching its conclusion), so overlapping workers would read each other's.
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? "line" : "list",
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: "on-first-retry",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    // Built first: the fixture imports the compiled server, so a spec can
    // never pass against a stale `dist`.
    command: "pnpm build && node e2e/fixture-server.mjs",
    url: `http://127.0.0.1:${PORT}/`,
    // Never adopt a server this run did not start. Reusing one leaves the specs
    // at the mercy of whatever is on the port: a stale fixture holding old
    // state, or a dev server built from different source. A run should mean the
    // same thing whatever else is on the machine.
    reuseExistingServer: false,
    stdout: "pipe",
  },
});
