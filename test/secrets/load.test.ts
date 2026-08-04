import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyOverrides, loadEnvOverrides } from "../../src/secrets/index.js";

describe("loadEnvOverrides", () => {
  let globalDir: string;
  let repoDir: string;

  beforeEach(async () => {
    globalDir = await mkdtemp(join(tmpdir(), "ghostrail-gsec-"));
    repoDir = await mkdtemp(join(tmpdir(), "ghostrail-rsec-"));
  });

  afterEach(async () => {
    await rm(globalDir, { recursive: true, force: true });
    await rm(repoDir, { recursive: true, force: true });
  });

  it("merges global then repo, with the repo file winning", async () => {
    await writeFile(
      join(globalDir, "secrets.env"),
      "LINEAR_API_KEY=from-global\nANTHROPIC_API_KEY=sk-g\n",
    );
    await writeFile(join(repoDir, ".ghostrail.env"), 'LINEAR_API_KEY="from-repo"\n');
    const { overrides } = await loadEnvOverrides(globalDir, repoDir);
    expect(overrides).toEqual({ LINEAR_API_KEY: "from-repo", ANTHROPIC_API_KEY: "sk-g" });
  });

  it("returns no overrides when neither file exists", async () => {
    expect((await loadEnvOverrides(globalDir, repoDir)).overrides).toEqual({});
  });

  it("uses only the global file when the repo file is absent", async () => {
    await writeFile(join(globalDir, "secrets.env"), "GH_TOKEN=ghp_global\n");
    expect((await loadEnvOverrides(globalDir, repoDir)).overrides).toEqual({
      GH_TOKEN: "ghp_global",
    });
  });
});

describe("applyOverrides", () => {
  it("applies overrides in place, letting a file value beat an ambient env var", () => {
    const env: Record<string, string | undefined> = {
      LINEAR_API_KEY: "from-env",
      PATH: "/usr/bin",
    };
    applyOverrides(env, { LINEAR_API_KEY: "from-repo", NEW: "x" });
    expect(env.LINEAR_API_KEY).toBe("from-repo");
    expect(env.NEW).toBe("x");
    expect(env.PATH).toBe("/usr/bin");
  });

  it("realizes the full precedence chain: repo > global > env", async () => {
    const globalDir = await mkdtemp(join(tmpdir(), "ghostrail-gsec-"));
    const repoDir = await mkdtemp(join(tmpdir(), "ghostrail-rsec-"));
    try {
      await writeFile(
        join(globalDir, "secrets.env"),
        "LINEAR_API_KEY=from-global\nONLY_GLOBAL=g\n",
      );
      await writeFile(join(repoDir, ".ghostrail.env"), "LINEAR_API_KEY=from-repo\n");
      const env: Record<string, string | undefined> = { LINEAR_API_KEY: "from-env", ONLY_ENV: "e" };
      const { overrides } = await loadEnvOverrides(globalDir, repoDir);
      applyOverrides(env, overrides);
      expect(env.LINEAR_API_KEY).toBe("from-repo"); // repo beats global beats env
      expect(env.ONLY_GLOBAL).toBe("g"); // global fills what env/repo lack
      expect(env.ONLY_ENV).toBe("e"); // env stays as the base
    } finally {
      await rm(globalDir, { recursive: true, force: true });
      await rm(repoDir, { recursive: true, force: true });
    }
  });
});
