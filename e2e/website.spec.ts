import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { expect, test } from "@playwright/test";

const WEBSITE_DIR = path.resolve(process.cwd(), "website");
const DIST_DIR = path.join(WEBSITE_DIR, "dist");

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".woff2": "font/woff2",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

let server: http.Server;
let baseUrl: string;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  if (!fs.existsSync(path.join(WEBSITE_DIR, "node_modules"))) {
    execFileSync("pnpm", ["--dir", WEBSITE_DIR, "install", "--frozen-lockfile"], {
      stdio: "inherit",
    });
  }
  execFileSync("pnpm", ["--dir", WEBSITE_DIR, "build"], { stdio: "inherit" });
  server = http.createServer((req, res) => {
    const urlPath = (req.url ?? "/").split("?")[0] ?? "/";
    let filePath = path.join(DIST_DIR, urlPath);
    if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
      filePath = path.join(filePath, "index.html");
    }
    if (!fs.existsSync(filePath)) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const ext = path.extname(filePath);
    res.writeHead(200, { "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream" });
    fs.createReadStream(filePath).pipe(res);
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Failed to bind static test server");
  }
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

test.afterAll(async () => {
  if (!server) return;
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test("landing page renders Lantern Signal Station, animated viaduct train, brass ticket, and interactive controls", async ({
  page,
}) => {
  await page.route("https://us.i.posthog.com/**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: '{"status":1}' }),
  );
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));

  await page.goto(`${baseUrl}/`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "Ghostrail: Software Factory on Rails.",
  );

  // Brass railway ticket CTA
  const ticketBtn = page.locator("#copy-ticket-btn");
  await expect(ticketBtn).toBeVisible();
  await expect(ticketBtn).toContainText("npx ghostrail install");

  // Animated 3D viaduct train and pause/resume toggle
  const trainRunner = page.locator("#viaduct-train-runner");
  await expect(trainRunner).toBeVisible();
  await expect(trainRunner).toHaveAttribute("data-running", "true");

  await page.getByRole("button", { name: "Pause train" }).click();
  await expect(trainRunner).toHaveAttribute("data-running", "false");
  await expect(page.getByRole("button", { name: "Resume train" })).toBeVisible();

  // Station Timetable core flows
  await expect(page.getByText("Station Timetable")).toBeVisible();
  await expect(page.getByRole("heading", { name: "ghostrail run" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "ghostrail respond" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "ghostrail board" })).toBeVisible();

  // Interactive ghostrail.toml template switcher
  await page.getByRole("tab", { name: "Content factory" }).click();
  await expect(page.locator("#toml-code-view")).toContainText('name = "draft-queue"');

  // Setup roadmap section
  await expect(page.locator("#roadmap")).toContainText("Phase 0");

  expect(errors).toEqual([]);
});

test("rendered docs, legal pages, and agent-readable endpoints resolve cleanly", async ({
  page,
  request,
}) => {
  await page.route("https://us.i.posthog.com/**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: '{"status":1}' }),
  );
  // Rendered docs straight from docs/
  await page.goto(`${baseUrl}/docs/`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Ghostrail");
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    "href",
    "https://ghostrail.dev/docs",
  );

  await page.goto(`${baseUrl}/docs/backends/`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

  await page.goto(`${baseUrl}/docs/config/`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Configuration reference");

  await page.goto(`${baseUrl}/docs/board/`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "Using the board and dashboard",
  );

  // Public legal pages unblocking TJ-1483
  await page.goto(`${baseUrl}/privacy/`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Privacy Policy");
  await expect(page.getByRole("main")).toContainText("cookieless");
  await expect(
    page.getByRole("main").getByRole("link", { name: "Telemetry & Privacy" }),
  ).toHaveAttribute("href", "/docs/privacy");

  const rawPrivacy = await request.get(`${baseUrl}/privacy.md`);
  expect(rawPrivacy.status()).toBe(200);
  expect(await rawPrivacy.text()).toContain('cookieless_mode: "always"');

  await page.goto(`${baseUrl}/terms/`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Terms of Use");

  // Agent-readable endpoints
  const llms = await request.get(`${baseUrl}/llms.txt`);
  expect(llms.status()).toBe(200);
  const llmsText = await llms.text();
  expect(llmsText).toContain("# Ghostrail");
  expect(llmsText).toContain("https://ghostrail.dev/config.md");
  expect(llmsText).not.toContain("/templates/code");

  const sitemap = await request.get(`${baseUrl}/sitemap.md`);
  expect(sitemap.status()).toBe(200);
  const sitemapText = await sitemap.text();
  expect(sitemapText).toContain("https://ghostrail.dev/ticks.md");
  expect(sitemapText).toContain("https://ghostrail.dev/config.md");
  expect(sitemapText).toContain("https://ghostrail.dev/board.md");

  const rawIndex = await request.get(`${baseUrl}/index.md`);
  expect(rawIndex.status()).toBe(200);
  expect(await rawIndex.text()).toContain("canonical: https://ghostrail.dev/index.md");

  const rawConfig = await request.get(`${baseUrl}/config.md`);
  expect(rawConfig.status()).toBe(200);
  expect(await rawConfig.text()).toContain("canonical: https://ghostrail.dev/config.md");

  const rawBoard = await request.get(`${baseUrl}/board.md`);
  expect(rawBoard.status()).toBe(200);
  expect(await rawBoard.text()).toContain("canonical: https://ghostrail.dev/board.md");
});

interface CapturedPostHogEvent {
  api_key: string;
  event: string;
  distinct_id: string;
  timestamp: string;
  properties: Record<string, unknown>;
}

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

test("cookieless website telemetry emits allowlisted events with zero storage and strips query/hash", async ({
  page,
}) => {
  const captured: CapturedPostHogEvent[] = [];
  await page.route("https://us.i.posthog.com/capture/", async (route) => {
    const raw = route.request().postData() ?? "{}";
    captured.push(JSON.parse(raw) as CapturedPostHogEvent);
    await route.fulfill({ status: 200, contentType: "application/json", body: '{"status":1}' });
  });

  await page.goto(`${baseUrl}/?token=secret&email=test@example.com#section`);

  await expect.poll(() => captured.length).toBeGreaterThanOrEqual(1);
  const pageview = captured[0];
  expect(pageview?.api_key).toBe("phc_qiDNpQrV2o7YkbjLR7gzRteP2obnFXXxskQVsCDrHBM6");
  expect(pageview?.event).toBe("$pageview");
  expect(pageview?.distinct_id).toMatch(UUID_V4_RE);
  expect(pageview?.properties.$ip).toBeNull();
  expect(pageview?.properties.$process_person_profile).toBe(false);
  expect(pageview?.properties.$pathname).toBe("/");
  expect(pageview?.properties.$current_url).toBe(`${baseUrl}/`);
  expect(JSON.stringify(pageview)).not.toContain("secret");
  expect(JSON.stringify(pageview)).not.toContain("test@example.com");

  await page.locator("#copy-ticket-btn").click();
  await expect.poll(() => captured.some((e) => e.event === "docs_copy_command")).toBe(true);
  const copyEvent = captured.find((e) => e.event === "docs_copy_command");
  expect(copyEvent?.properties.section).toBe("hero-install");
  expect(copyEvent?.properties.$ip).toBeNull();
  expect(copyEvent?.properties.$process_person_profile).toBe(false);
  expect(copyEvent?.distinct_id).toBe(pageview?.distinct_id);

  // Zero cookies, localStorage, or sessionStorage written
  const storageState = await page.evaluate(() => {
    const g = globalThis as unknown as {
      document: { cookie: string };
      localStorage: { length: number };
      sessionStorage: { length: number };
    };
    return {
      cookie: g.document.cookie,
      localStorageLength: g.localStorage.length,
      sessionStorageLength: g.sessionStorage.length,
    };
  });
  expect(storageState).toEqual({
    cookie: "",
    localStorageLength: 0,
    sessionStorageLength: 0,
  });

  // Clicking primary CTA emits cta_clicked and navigation creates a fresh ephemeral distinct_id
  await page.getByRole("link", { name: /5-Minute Quickstart/i }).click();
  await expect(page).toHaveURL(/\/docs\/?$/);
  await expect.poll(() => captured.some((e) => e.event === "cta_clicked")).toBe(true);
  const ctaEvent = captured.find((e) => e.event === "cta_clicked");
  expect(ctaEvent?.properties.target).toBe("hero-quickstart");
  expect(ctaEvent?.properties.$ip).toBeNull();

  await expect
    .poll(() => captured.filter((e) => e.event === "$pageview").length)
    .toBeGreaterThanOrEqual(2);
  const docsPageview = captured.filter((e) => e.event === "$pageview")[1];
  expect(docsPageview?.properties.$pathname).toMatch(/^\/docs\/?$/);
  expect(docsPageview?.distinct_id).toMatch(UUID_V4_RE);
  expect(docsPageview?.distinct_id).not.toBe(pageview?.distinct_id);
});

test("website telemetry sends zero requests when Do Not Track or Global Privacy Control is set", async ({
  browser,
}) => {
  for (const signal of ["doNotTrack", "globalPrivacyControl"] as const) {
    const context = await browser.newContext();
    const page = await context.newPage();
    if (signal === "doNotTrack") {
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "doNotTrack", { value: "1", configurable: true });
      });
    } else {
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "globalPrivacyControl", {
          value: true,
          configurable: true,
        });
      });
    }

    const requests: string[] = [];
    await page.route("https://us.i.posthog.com/**", async (route) => {
      requests.push(route.request().url());
      await route.fulfill({ status: 200, contentType: "application/json", body: '{"status":1}' });
    });

    await page.goto(`${baseUrl}/`);
    await page.locator("#copy-ticket-btn").click();
    await expect(page.locator("#ticket-hint")).not.toHaveText("");
    expect(requests).toEqual([]);

    await context.close();
  }
});
