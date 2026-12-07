import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { expect, test } from "@playwright/test";

const DIST_DIR = path.resolve(process.cwd(), "website/dist");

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
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test("landing page renders Perimeter Trestle Express, animated train, and interactive controls", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));

  await page.goto(`${baseUrl}/`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "One light left on, on rails that hold.",
  );

  // Perimeter train sprite and pause toggle
  const trainRunner = page.locator("#ghost-train-runner");
  await expect(trainRunner).toBeVisible();
  await expect(trainRunner).toHaveAttribute("data-running", "true");

  const toggleBtn = page.getByRole("button", { name: "Pause train" });
  await toggleBtn.click();
  await expect(trainRunner).toHaveAttribute("data-running", "false");
  await expect(page.getByRole("button", { name: "Resume train" })).toBeVisible();

  // Interactive 6-stage loop station rail
  await page.getByRole("tab", { name: /Open PR/i }).click();
  await expect(page.locator("#panel-open-pr")).toBeVisible();
  await expect(page.locator("#panel-open-pr")).toContainText("Never auto-merges");

  // Interactive ghostrail.toml template switcher
  await page.getByRole("tab", { name: "Content factory" }).click();
  await expect(page.locator("#toml-code-view")).toContainText('name = "draft-queue"');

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

  // Public legal pages unblocking TJ-1483
  await page.goto(`${baseUrl}/privacy/`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Privacy Policy");

  await page.goto(`${baseUrl}/terms/`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Terms of Use");

  // Agent-readable endpoints
  const llms = await request.get(`${baseUrl}/llms.txt`);
  expect(llms.status()).toBe(200);
  expect(await llms.text()).toContain("# Ghostrail");

  const sitemap = await request.get(`${baseUrl}/sitemap.md`);
  expect(sitemap.status()).toBe(200);
  expect(await sitemap.text()).toContain("https://ghostrail.dev/ticks.md");

  const rawIndex = await request.get(`${baseUrl}/index.md`);
  expect(rawIndex.status()).toBe(200);
  expect(await rawIndex.text()).toContain("canonical: https://ghostrail.dev/index.md");
});
