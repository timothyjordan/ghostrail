/**
 * Every fixture server the browser specs need, in one process.
 *
 * One process rather than a `webServer` entry each, because only one of them
 * can own the build: two entries start concurrently, and the one that did not
 * build would race the other's `tsc` and import a half-written `dist`.
 *
 * The board binds first and the dashboard last, so the URL Playwright waits on
 * is the last to come up. When it answers, everything else already has.
 */
import "./board-fixture.mjs";
import "./dashboard-fixture.mjs";
