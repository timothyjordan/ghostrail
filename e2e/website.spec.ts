import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { expect, test } from "@playwright/test";

const WEBSITE_DIR = path.resolve(process.cwd(), "website");
const DIST_DIR = path.join(WEBSITE_DIR, "dist");
const TEST_GA4_ID = "G-TEST123456";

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
let inertIndexHtml = "";
const serverRequestLog: string[] = [];

function cleanGaEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  env.GA4_MEASUREMENT_ID = undefined;
  env.PUBLIC_GA4_MEASUREMENT_ID = undefined;
  return env;
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  if (!fs.existsSync(path.join(WEBSITE_DIR, "node_modules"))) {
    execFileSync("pnpm", ["--dir", WEBSITE_DIR, "install", "--frozen-lockfile"], {
      stdio: "inherit",
    });
  }

  // First verify an unconfigured build stays inert.
  execFileSync("pnpm", ["--dir", WEBSITE_DIR, "build"], {
    stdio: "inherit",
    env: cleanGaEnv(),
  });
  inertIndexHtml = fs.readFileSync(path.join(DIST_DIR, "index.html"), "utf8");

  // Then rebuild with a synthetic GA4 measurement ID for interactive E2E checks.
  execFileSync("pnpm", ["--dir", WEBSITE_DIR, "build"], {
    stdio: "inherit",
    env: { ...cleanGaEnv(), GA4_MEASUREMENT_ID: TEST_GA4_ID },
  });

  server = http.createServer((req, res) => {
    const urlPath = (req.url ?? "/").split("?")[0] ?? "/";
    serverRequestLog.push(urlPath);
    let filePath = path.join(DIST_DIR, urlPath);
    if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
      if (!urlPath.endsWith("/")) {
        res.writeHead(307, { Location: `${urlPath}/` });
        res.end();
        return;
      }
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
    const headers: Record<string, string> = {
      "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream",
    };
    if (urlPath.startsWith("/fonts/")) {
      headers["Cache-Control"] = "public, max-age=86400, stale-while-revalidate=604800";
    } else if (urlPath.startsWith("/_astro/")) {
      headers["Cache-Control"] = "public, max-age=31536000, immutable";
    } else {
      headers["Cache-Control"] = "public, max-age=0, must-revalidate";
    }
    res.writeHead(200, headers);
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

async function stubGoogleAnalytics(page: import("@playwright/test").Page): Promise<string[]> {
  const requests: string[] = [];
  await page.route("https://www.googletagmanager.com/**", async (route) => {
    requests.push(route.request().url());
    await route.fulfill({ status: 200, contentType: "application/javascript", body: "" });
  });
  await page.route("https://www.google-analytics.com/**", async (route) => {
    requests.push(route.request().url());
    await route.fulfill({ status: 204, body: "" });
  });
  return requests;
}

test("unconfigured website build stays inert with zero Google Analytics markup", () => {
  expect(inertIndexHtml).not.toContain("googletagmanager.com");
  expect(inertIndexHtml).not.toContain("gtag/js");
});

test("landing page renders Lantern Signal Station, animated viaduct train, brass ticket, and interactive controls", async ({
  page,
}) => {
  await stubGoogleAnalytics(page);
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));

  await page.goto(`${baseUrl}/`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "Ghostrail: Your coding agent on rails",
  );

  // Brass railway ticket CTA with agent/CLI quickstart tabs
  const ticketBtn = page.locator("#copy-ticket-btn");
  await expect(ticketBtn).toBeVisible();
  await expect(ticketBtn).toHaveAttribute("data-mode", "agent");
  await expect(ticketBtn).toContainText("npx ghostrail install");
  await expect(ticketBtn).toContainText("SKILL.md");

  await page.getByRole("tab", { name: "Start on your command line" }).click();
  await expect(ticketBtn).toHaveAttribute("data-mode", "cli");
  await expect(ticketBtn).toContainText("ghostrail init code && ghostrail doctor");

  // Animated 3D viaduct train toggles pause/resume when clicked directly, and via the keyboard-only toggle
  const trainRunner = page.locator("#viaduct-train-runner");
  const a11yToggle = page.locator("#a11y-toggle-train");
  await expect(trainRunner).toBeVisible();
  await expect(trainRunner).toHaveAttribute("data-running", "true");
  await expect(trainRunner).toHaveAttribute("tabindex", "-1");

  // Dispatch click on the train (timing-independent of animation frame and position)
  await trainRunner.dispatchEvent("click");
  await expect(trainRunner).toHaveAttribute("data-running", "false");
  await expect(trainRunner).toHaveAttribute("aria-label", "Resume train");
  await expect(a11yToggle).toHaveAttribute("aria-pressed", "true");

  // Resume through the stationary focus-visible keyboard control
  await a11yToggle.focus();
  await page.keyboard.press("Enter");
  await expect(trainRunner).toHaveAttribute("data-running", "true");
  await expect(trainRunner).toHaveAttribute("aria-label", "Pause train");
  await expect(a11yToggle).toHaveAttribute("aria-pressed", "false");

  // Core flows board
  await expect(page.getByRole("heading", { name: "ghostrail run" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "ghostrail respond" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "ghostrail board" })).toBeVisible();

  // Interactive ghostrail.toml template switcher
  await page.getByRole("tab", { name: "Content factory" }).click();
  await expect(page.locator("#toml-code-view")).toContainText('name = "draft-queue"');

  expect(errors).toEqual([]);
});

test("rendered docs, legal pages, and agent-readable endpoints resolve cleanly", async ({
  page,
  request,
}) => {
  await stubGoogleAnalytics(page);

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
  await expect(page.getByRole("main")).toContainText("Google Analytics 4");
  await expect(
    page.getByRole("main").getByRole("link", { name: "Telemetry & Privacy" }),
  ).toHaveAttribute("href", "/docs/privacy/");

  const rawPrivacy = await request.get(`${baseUrl}/privacy.md`);
  expect(rawPrivacy.status()).toBe(200);
  expect(await rawPrivacy.text()).toContain("Google Analytics 4");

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

test("docs navigation avoids FOUS, 307 redirects, font revalidation, and layout shift (TJ-2314)", async ({
  browser,
}) => {
  // 1. Built docs HTML inlines all styles, declares dark color-scheme, and preloads latin fonts.
  for (const rel of ["docs/index.html", "docs/setup/index.html", "docs/backends/index.html"]) {
    const html = fs.readFileSync(path.join(DIST_DIR, rel), "utf8");
    expect(html).not.toContain('rel="stylesheet"');
    expect(html).toContain('<meta name="color-scheme" content="dark">');
    expect(html).toContain('href="/fonts/onest-latin.woff2" as="font"');
    expect(html).toContain('href="/fonts/bricolage-grotesque-latin.woff2" as="font"');
    expect(html).toContain('href="/fonts/jetbrains-mono-latin.woff2" as="font"');
  }

  // Every built HTML page uses trailing-slash /docs/ hrefs so clicks never trigger Cloudflare 307s.
  const htmlFiles = [
    "index.html",
    "404.html",
    "privacy/index.html",
    "terms/index.html",
    "docs/index.html",
    "docs/setup/index.html",
    "docs/config/index.html",
    "docs/ticks/index.html",
    "docs/backends/index.html",
    "docs/board/index.html",
    "docs/factory-research/index.html",
    "docs/privacy/index.html",
  ];
  for (const rel of htmlFiles) {
    const html = fs.readFileSync(path.join(DIST_DIR, rel), "utf8");
    const docsHrefs = [...html.matchAll(/href="(\/docs[^"]*)"/g)].map((m) => m[1] ?? "");
    const unslashed = docsHrefs.filter((href) => {
      const pathPart = href.split("#")[0] ?? "";
      return !pathPart.endsWith("/");
    });
    expect(unslashed, `non-trailing-slash /docs hrefs in ${rel}`).toEqual([]);
  }

  // 2. Cloudflare Workers Static Assets _headers configures browser caching for fonts and Astro assets.
  const headersFile = fs.readFileSync(path.join(DIST_DIR, "_headers"), "utf8");
  expect(headersFile).toMatch(
    /\/fonts\/\*\s+Cache-Control:\s*public,\s*max-age=86400,\s*stale-while-revalidate=604800/,
  );
  expect(headersFile).toMatch(
    /\/_astro\/\*\s+Cache-Control:\s*public,\s*max-age=31536000,\s*immutable/,
  );

  // 3. Warm navigation across docs sidebar links avoids 307 redirects, font network hits, sidebar height jitter, and CLS.
  const installClsObserver = () => {
    const g = globalThis as unknown as {
      __clsEntries?: number[];
      PerformanceObserver: new (
        cb: (list: {
          getEntries: () => Array<{ value: number; hadRecentInput: boolean }>;
        }) => void,
      ) => { observe: (opts: { type: string; buffered: boolean }) => void };
    };
    g.__clsEntries = [];
    new g.PerformanceObserver((list) => {
      for (const shift of list.getEntries()) {
        if (!shift.hadRecentInput) {
          g.__clsEntries?.push(shift.value);
        }
      }
    }).observe({ type: "layout-shift", buffered: true });
  };

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  // Avoid page.route() here because Playwright route interception disables Chromium's HTTP cache;
  // setting Do Not Track suppresses GA4 without interfering with browser caching.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "doNotTrack", { value: "1", configurable: true });
  });
  await page.addInitScript(installClsObserver);

  await page.goto(`${baseUrl}/docs/`, { waitUntil: "networkidle" });
  await page.evaluate(async () => {
    const doc = (globalThis as unknown as { document: { fonts: { ready: Promise<unknown> } } })
      .document;
    await doc.fonts.ready;
  });

  const navTargets = [
    { label: "Setup Guide", path: "/docs/setup/", heading: "Setting up a Ghostrail factory" },
    { label: "Configuration Reference", path: "/docs/config/", heading: "Configuration reference" },
    { label: "Isolation Backends", path: "/docs/backends/", heading: "Choosing a backend" },
  ];

  for (const target of navTargets) {
    serverRequestLog.length = 0;
    const sidebar = page.getByRole("complementary", { name: "Documentation navigation" });
    await sidebar.getByRole("link", { name: target.label }).click();
    await expect(page).toHaveURL(`${baseUrl}${target.path}`);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(target.heading);

    const metrics = await page.evaluate(async () => {
      const g = globalThis as unknown as {
        __clsEntries?: number[];
        requestAnimationFrame: (cb: () => void) => number;
        getComputedStyle: (el: unknown) => { scrollbarGutter: string };
        document: {
          documentElement: unknown;
          fonts: { ready: Promise<unknown> };
          querySelector: (
            sel: string,
          ) => { getBoundingClientRect: () => { height: number } } | null;
        };
      };
      await g.document.fonts.ready;
      await new Promise<void>((resolve) =>
        g.requestAnimationFrame(() => g.requestAnimationFrame(() => resolve())),
      );
      const active = g.document.querySelector(".docs-sidebar a.active")?.getBoundingClientRect();
      const inactive = g.document
        .querySelector(".docs-sidebar a:not(.active)")
        ?.getBoundingClientRect();
      const gutter = g.getComputedStyle(g.document.documentElement).scrollbarGutter;
      const entries = g.__clsEntries ?? [];
      return {
        activeHeight: active?.height ?? 0,
        inactiveHeight: inactive?.height ?? 0,
        scrollbarGutter: gutter,
        cls: entries.reduce((sum, v) => sum + v, 0),
      };
    });

    // Only the HTML page itself should hit the origin on warm navigation (zero redirects, zero CSS, zero fonts).
    expect(serverRequestLog).toEqual([target.path]);
    expect(Math.abs(metrics.activeHeight - metrics.inactiveHeight)).toBeLessThan(0.5);
    expect(metrics.scrollbarGutter).toBe("stable");
    expect(metrics.cls).toBe(0);
  }
  await context.close();

  // 4. Cold-cache Slow 4G load keeps CLS near zero thanks to metric-matched font fallbacks.
  const coldContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const coldPage = await coldContext.newPage();
  await stubGoogleAnalytics(coldPage);
  const cdp = await coldContext.newCDPSession(coldPage);
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 250,
    downloadThroughput: (1.6 * 1024 * 1024) / 8,
    uploadThroughput: (750 * 1024) / 8,
  });
  await coldPage.addInitScript(installClsObserver);
  await coldPage.goto(`${baseUrl}/docs/backends/`, { waitUntil: "networkidle" });
  const coldCls = await coldPage.evaluate(async () => {
    const g = globalThis as unknown as {
      __clsEntries?: number[];
      requestAnimationFrame: (cb: () => void) => number;
      document: { fonts: { ready: Promise<unknown> } };
    };
    await g.document.fonts.ready;
    await new Promise<void>((resolve) =>
      g.requestAnimationFrame(() => g.requestAnimationFrame(() => resolve())),
    );
    const entries = g.__clsEntries ?? [];
    return entries.reduce((sum, v) => sum + v, 0);
  });
  expect(coldCls).toBeLessThan(0.005);
  await coldContext.close();
});

test("GA4 website analytics loads async gtag.js and queues allowlisted events", async ({
  page,
}) => {
  const requests = await stubGoogleAnalytics(page);
  await page.goto(`${baseUrl}/`);

  await expect.poll(() => requests.some((u) => u.includes(`gtag/js?id=${TEST_GA4_ID}`))).toBe(true);

  const readDataLayer = () =>
    page.evaluate(() => {
      const dl = (globalThis as unknown as { dataLayer?: ArrayLike<unknown>[] }).dataLayer ?? [];
      return dl.map((entry) => Array.from(entry));
    });

  const initialLayer = await readDataLayer();
  expect(initialLayer).toContainEqual([
    "config",
    TEST_GA4_ID,
    {
      anonymize_ip: true,
      allow_google_signals: false,
      allow_ad_personalization_signals: false,
      cookie_flags: "SameSite=None;Secure",
    },
  ]);
  expect(initialLayer).toContainEqual([
    "event",
    "docs_section_view",
    { path_category: "home", app_name: "website" },
  ]);

  await page.locator("#copy-ticket-btn").click();
  await expect
    .poll(async () =>
      (await readDataLayer()).some(
        (entry) =>
          entry[0] === "event" &&
          entry[1] === "docs_copy_command" &&
          (entry[2] as Record<string, unknown>)?.section === "hero-install",
      ),
    )
    .toBe(true);

  await page.locator(".quickstart-link").evaluate((el) => {
    el.addEventListener("click", (ev: { preventDefault(): void }) => ev.preventDefault(), {
      once: true,
    });
  });
  await page.locator(".quickstart-link").click();
  await expect
    .poll(async () =>
      (await readDataLayer()).some(
        (entry) =>
          entry[0] === "event" &&
          entry[1] === "cta_clicked" &&
          (entry[2] as Record<string, unknown>)?.target === "hero-quickstart",
      ),
    )
    .toBe(true);

  // Docs code copy event uses allowlisted docs-<slug>
  await page.goto(`${baseUrl}/docs/setup/`);
  await page.locator(".docs-article pre").first().dispatchEvent("copy");
  await expect
    .poll(async () =>
      (await readDataLayer()).some(
        (entry) =>
          entry[0] === "event" &&
          entry[1] === "docs_copy_command" &&
          (entry[2] as Record<string, unknown>)?.section === "docs-setup",
      ),
    )
    .toBe(true);
});

test("GA4 website analytics honors DNT, GPC, /privacy opt-out toggle, and restricted localStorage", async ({
  browser,
}) => {
  // 1. DNT and GPC suppress gtag.js completely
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
    const requests = await stubGoogleAnalytics(page);
    await page.goto(`${baseUrl}/`);
    await page.locator("#copy-ticket-btn").click();
    expect(requests).toEqual([]);
    await context.close();
  }

  // 2. /privacy toggle persists opt-out, immediately stops same-page events, and suppresses subsequent loads
  {
    const context = await browser.newContext();
    const page = await context.newPage();
    const requests = await stubGoogleAnalytics(page);

    await page.goto(`${baseUrl}/privacy/`);
    const toggle = page.locator("#ga-opt-out-toggle");
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#ga-opt-out-status")).toContainText("opted out");

    // Same-page events stop immediately and GA disable flag is set
    const gaDisabled = await page.evaluate(
      (id) => (globalThis as unknown as Record<string, unknown>)[`ga-disable-${id}`],
      TEST_GA4_ID,
    );
    expect(gaDisabled).toBe(true);

    const beforeLayerLen = await page.evaluate(
      () => ((globalThis as unknown as { dataLayer?: unknown[] }).dataLayer ?? []).length,
    );
    await page.locator('[data-telemetry-cta="footer-github"]').evaluate((el) => {
      el.addEventListener("click", (ev: { preventDefault(): void }) => ev.preventDefault(), {
        once: true,
      });
    });
    await page.locator('[data-telemetry-cta="footer-github"]').click();
    const afterLayerLen = await page.evaluate(
      () => ((globalThis as unknown as { dataLayer?: unknown[] }).dataLayer ?? []).length,
    );
    expect(afterLayerLen).toBe(beforeLayerLen);

    requests.length = 0;
    await page.goto(`${baseUrl}/`);
    expect(requests).toEqual([]);
    await context.close();
  }

  // 3. Restricted localStorage throwing SecurityError surfaces fallback guidance with zero page errors
  {
    const context = await browser.newContext();
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    await page.addInitScript(() => {
      Object.defineProperty(globalThis, "localStorage", {
        get() {
          throw new DOMException("Storage disabled", "SecurityError");
        },
        configurable: true,
      });
    });
    await stubGoogleAnalytics(page);
    await page.goto(`${baseUrl}/privacy/`);
    await page.locator("#ga-opt-out-toggle").click();
    await expect(page.locator("#ga-opt-out-status")).toContainText("could not be saved");
    await expect(page.locator("#ga-opt-out-status")).toContainText(
      "Analytics is disabled for this page view",
    );
    const fallbackDisabled = await page.evaluate(
      (id) => (globalThis as unknown as Record<string, unknown>)[`ga-disable-${id}`],
      TEST_GA4_ID,
    );
    expect(fallbackDisabled).toBe(true);
    await page.goto(`${baseUrl}/`);
    expect(errors).toEqual([]);
    await context.close();
  }
});
