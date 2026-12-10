import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { injectTelemetryConfig, loadEnvLocal } from "../../scripts/inject-telemetry-config.mjs";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ghostrail-inject-telemetry-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("scripts/inject-telemetry-config.mjs", () => {
  it("parses .env.local with export prefixes, quotes, comments, and blank lines without overwriting existing env", () => {
    const dir = makeTempDir();
    const envPath = join(dir, ".env.local");
    writeFileSync(
      envPath,
      [
        "# comment line",
        "",
        'export GA4_MEASUREMENT_ID="G-EXPORT123"',
        "GA4_MP_API_SECRET='secret-val'",
        "EXISTING_KEY=from-file",
        "INVALID KEY=ignored",
      ].join("\n"),
      "utf8",
    );

    const env: Record<string, string | undefined> = {
      EXISTING_KEY: "from-shell",
      GA4_MEASUREMENT_ID: undefined,
    };
    loadEnvLocal(envPath, env);

    expect(env.GA4_MEASUREMENT_ID).toBe("G-EXPORT123");
    expect(env.GA4_MP_API_SECRET).toBe("secret-val");
    expect(env.EXISTING_KEY).toBe("from-shell");
  });

  it("generates src/generated/telemetry-config.ts from env and .env.local with real env winning", () => {
    const dir = makeTempDir();
    writeFileSync(
      join(dir, ".env.local"),
      'GA4_MEASUREMENT_ID="G-FROMFILE"\nGA4_MP_API_SECRET=secret-from-file\n',
      "utf8",
    );

    const env: Record<string, string | undefined> = {
      GA4_MP_API_SECRET: "secret-from-ci",
    };
    const result = injectTelemetryConfig(dir, env);

    expect(result.measurementId).toBe("G-FROMFILE");
    expect(result.apiSecret).toBe("secret-from-ci");

    const generated = readFileSync(join(dir, "src/generated/telemetry-config.ts"), "utf8");
    expect(generated).toContain('export const GA4_MEASUREMENT_ID: string | null = "G-FROMFILE";');
    expect(generated).toContain(
      'export const GA4_MP_API_SECRET: string | null = "secret-from-ci";',
    );
  });

  it("writes null values when neither env nor .env.local defines GA4 keys", () => {
    const dir = makeTempDir();
    const env: Record<string, string | undefined> = {};
    const result = injectTelemetryConfig(dir, env);

    expect(result.measurementId).toBeNull();
    expect(result.apiSecret).toBeNull();

    const generated = readFileSync(join(dir, "src/generated/telemetry-config.ts"), "utf8");
    expect(generated).toContain("export const GA4_MEASUREMENT_ID: string | null = null;");
    expect(generated).toContain("export const GA4_MP_API_SECRET: string | null = null;");
  });
});
