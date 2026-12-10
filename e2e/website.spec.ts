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
  if (!fs.existsSync(path.join(DIST_DIR, "index.html"))) {
    execFileSync("pnpm", ["--dir", WEBSITE_DIR, "install", "--frozen-lockfile"], {
      stdio: "inherit",
    });
    execFileSync("pnpm", ["--dir", WEBSITE_DIR, "build"], { stdio: "inherit" });
  }
  server = http.createServer((req, res) => {
    const urlPath = (req.url ?? "/").split("?")[0] ?? "/";
    let filePath = path.join(DIST_DIR, urlPath);
    if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
      filePath = path.join(filePath, "index.html");
    }
    if (!fs.existsSync(filePath)) {
      const notFoundPage = path.join(DIST_DIR, "404.html");
      if (fs.existsSync(notFoundPage)) {
        res.writeHead(404, { "Content-Type": "text/html; charset=utf-8" });
        fs.createReadStream(notFoundPage).pipe(res);
      } else {
        res.writeHead(404);
        res.end("Not found");
      }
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

  // Branded 404 page emitted for Workers Static Assets `not_found_handling: "404-page"`
  expect(fs.existsSync(path.join(DIST_DIR, "404.html"))).toBe(true);
  const notFound = await request.get(`${baseUrl}/docs/does-not-exist/`);
  expect(notFound.status()).toBe(404);
  const notFoundHtml = await notFound.text();
  expect(notFoundHtml).toContain("Off the rails");
  expect(notFoundHtml).toContain('<meta name="robots" content="noindex">');
  expect(notFoundHtml).not.toContain('rel="canonical"');
});
