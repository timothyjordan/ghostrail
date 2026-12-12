import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DASHBOARD_TOKEN_FILE, ensureDashboardToken } from "../../src/global/dashboard-token.js";

describe("ensureDashboardToken", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "ghostrail-dash-token-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("creates a 0600 token file with 48 hex chars when missing", async () => {
    const dir = join(root, "nested-config");
    const token = await ensureDashboardToken(dir);

    expect(token).toMatch(/^[0-9a-f]{48}$/);

    const tokenPath = join(dir, DASHBOARD_TOKEN_FILE);
    const content = await readFile(tokenPath, "utf8");
    expect(content.trim()).toBe(token);

    const fileMode = (await stat(tokenPath)).mode & 0o777;
    expect(fileMode).toBe(0o600);
  });

  it("reuses an existing token on repeat calls and tightens permissions to 0600", async () => {
    const first = await ensureDashboardToken(root);
    const tokenPath = join(root, DASHBOARD_TOKEN_FILE);
    await chmod(tokenPath, 0o644);

    const second = await ensureDashboardToken(root);

    expect(second).toBe(first);
    const fileMode = (await stat(tokenPath)).mode & 0o777;
    expect(fileMode).toBe(0o600);
  });

  it("regenerates a token when the existing file is empty or whitespace-only", async () => {
    const tokenPath = join(root, DASHBOARD_TOKEN_FILE);
    await writeFile(tokenPath, "   \n\t  ", "utf8");
    await chmod(tokenPath, 0o644);

    const token = await ensureDashboardToken(root);

    expect(token).toMatch(/^[0-9a-f]{48}$/);
    expect((await readFile(tokenPath, "utf8")).trim()).toBe(token);
    expect((await stat(tokenPath)).mode & 0o777).toBe(0o600);
  });

  it("converges on one persisted token under concurrent calls", async () => {
    const dir = join(root, "concurrent");
    const [a, b] = await Promise.all([ensureDashboardToken(dir), ensureDashboardToken(dir)]);

    expect(a).toMatch(/^[0-9a-f]{48}$/);
    expect(b).toBe(a);
    expect((await readFile(join(dir, DASHBOARD_TOKEN_FILE), "utf8")).trim()).toBe(a);
  });
});
