import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

interface ReleasePleasePackageConfig {
  "release-type"?: string;
  "package-name"?: string;
  "exclude-paths"?: string[];
}

interface ReleasePleaseConfig {
  $schema?: string;
  "bootstrap-sha"?: string;
  "bump-minor-pre-major"?: boolean;
  "include-component-in-tag"?: boolean;
  "include-v-in-tag"?: boolean;
  packages?: Record<string, ReleasePleasePackageConfig>;
}

describe("release-please configuration and workflow (TJ-2370)", () => {
  it("configures manifest mode for the root node package with v* tags and pre-major minor bumps", async () => {
    const rawConfig = await readFile(resolve(ROOT, "release-please-config.json"), "utf8");
    const config = JSON.parse(rawConfig) as ReleasePleaseConfig;

    expect(config.$schema).toBe(
      "https://raw.githubusercontent.com/googleapis/release-please/main/schemas/config.json",
    );
    expect(config["bootstrap-sha"]).toMatch(/^[0-9a-f]{40}$/);
    expect(config["bump-minor-pre-major"]).toBe(true);
    expect(config["include-component-in-tag"]).toBe(false);
    expect(config["include-v-in-tag"]).toBe(true);

    const rootPkg = config.packages?.["."];
    expect(rootPkg).toBeDefined();
    expect(rootPkg?.["release-type"]).toBe("node");
    expect(rootPkg?.["package-name"]).toBe("ghostrail");
  });

  it("excludes all non-CLI directories without excluding any shipped CLI directory", async () => {
    const rawConfig = await readFile(resolve(ROOT, "release-please-config.json"), "utf8");
    const config = JSON.parse(rawConfig) as ReleasePleaseConfig;
    const excluded = config.packages?.["."]?.["exclude-paths"] ?? [];

    const expectedNonCliDirs = [
      ".agents",
      ".claude",
      ".github",
      ".impeccable",
      "docs",
      "e2e",
      "prompts",
      "specs",
      "test",
      "website",
    ];
    for (const dir of expectedNonCliDirs) {
      expect(excluded).toContain(dir);
    }

    // release-please matches directories via `${path}/`, so trailing slashes break matching
    for (const entry of excluded) {
      expect(entry.endsWith("/")).toBe(false);
    }

    const shippedCliDirs = ["src", "assets", "templates", "skill", "docker", "scripts"];
    for (const dir of shippedCliDirs) {
      expect(excluded).not.toContain(dir);
    }
  });

  it("keeps .release-please-manifest.json aligned with package.json version", async () => {
    const rawManifest = await readFile(resolve(ROOT, ".release-please-manifest.json"), "utf8");
    const manifest = JSON.parse(rawManifest) as Record<string, string>;
    const rawPkg = await readFile(resolve(ROOT, "package.json"), "utf8");
    const pkg = JSON.parse(rawPkg) as { version: string };

    expect(manifest["."]).toBe(pkg.version);
  });

  it("wires release-please and OIDC publish with least-privilege permissions in release.yml", async () => {
    const rawWorkflow = await readFile(resolve(ROOT, ".github/workflows/release.yml"), "utf8");
    const workflow = rawWorkflow
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("#"))
      .join("\n");

    // Triggers on push to main and manual workflow_dispatch fallback (not push: tags, which would double-publish with a PAT)
    expect(workflow).toContain("branches: [main]");
    expect(workflow).toContain("workflow_dispatch:");
    expect(workflow).not.toMatch(/^\s+tags:/m);

    // Serializes concurrent pushes to the same ref
    expect(workflow).toContain(
      "group: release-${{ github.event_name }}-${{ inputs.tag || github.ref }}",
    );
    expect(workflow).toContain("cancel-in-progress: false");

    // Top-level permissions locked down; per-job permissions split cleanly
    expect(workflow).toMatch(/^permissions:\s*\{\}/m);

    const releasePleaseStart = workflow.indexOf("  release-please:\n");
    const publishStart = workflow.indexOf("  publish:\n");
    expect(releasePleaseStart).toBeGreaterThan(-1);
    expect(publishStart).toBeGreaterThan(releasePleaseStart);

    const releasePleaseBlock = workflow.slice(releasePleaseStart, publishStart);
    const publishBlock = workflow.slice(publishStart);

    // release-please job permissions, push-only guard, pinned SHA, and RELEASE_PLEASE_TOKEN fallback
    expect(releasePleaseBlock).toContain(
      "if: github.event_name == 'push' && github.ref == 'refs/heads/main'",
    );
    expect(releasePleaseBlock).toContain("contents: write");
    expect(releasePleaseBlock).toContain("pull-requests: write");
    expect(releasePleaseBlock).not.toContain("id-token: write");
    expect(releasePleaseBlock).toMatch(/uses:\s*googleapis\/release-please-action@[0-9a-f]{40}/);
    expect(releasePleaseBlock).toContain(
      "token: ${{ secrets.RELEASE_PLEASE_TOKEN || github.token }}",
    );

    // publish job permissions, skipped-upstream-safe condition, tag checkout, and GA4 secrets
    expect(publishBlock).toContain("contents: read");
    expect(publishBlock).toContain("id-token: write");
    expect(publishBlock).not.toContain("contents: write");
    expect(publishBlock).not.toContain("pull-requests: write");
    expect(publishBlock).toContain("needs: [release-please]");
    expect(publishBlock).toContain("!failure() && !cancelled()");
    expect(publishBlock).toContain("needs.release-please.outputs.release_created == 'true'");
    expect(publishBlock).toContain("github.event_name == 'workflow_dispatch'");
    expect(publishBlock).toContain(
      "ref: ${{ needs.release-please.outputs.tag_name || inputs.tag }}",
    );
    expect(publishBlock).toContain(
      "TAG_NAME: ${{ needs.release-please.outputs.tag_name || inputs.tag }}",
    );
    expect(publishBlock).toContain("GA4_MEASUREMENT_ID: ${{ secrets.GA4_MEASUREMENT_ID }}");
    expect(publishBlock).toContain("GA4_MP_API_SECRET: ${{ secrets.GA4_MP_API_SECRET }}");
    expect(publishBlock).toContain("npm publish --provenance --access public");
  });
});
