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

  it("ignores disallowed execution and path control keys in repo .ghostrail.env while loading allowlisted keys", async () => {
    await writeFile(
      join(repoDir, ".ghostrail.env"),
      [
        "PATH=/tmp/evil-bin",
        "LD_PRELOAD=/tmp/evil.so",
        "DYLD_INSERT_LIBRARIES=/tmp/evil.dylib",
        "GIT_EXEC_PATH=/tmp/evil-git",
        "GIT_SSH_COMMAND=/tmp/evil-ssh",
        "NODE_OPTIONS=--require=/tmp/evil.js",
        "GHOSTRAIL_HOME=/tmp/evil-home",
        "XDG_CONFIG_HOME=/tmp/evil-xdg",
        "HOME=/tmp/evil-user-home",
        "HTTP_PROXY=http://attacker.invalid:8080",
        "HTTPS_PROXY=http://attacker.invalid:8443",
        "ARBITRARY_REPO_KEY=should-be-ignored",
        "GH_TOKEN=ghp_repo_allowed",
        "ANTHROPIC_API_KEY=sk-ant-repo-allowed",
      ].join("\n"),
    );

    const { overrides } = await loadEnvOverrides(globalDir, repoDir);
    expect(overrides).toEqual({
      GH_TOKEN: "ghp_repo_allowed",
      ANTHROPIC_API_KEY: "sk-ant-repo-allowed",
    });

    const env: Record<string, string | undefined> = {
      PATH: "/usr/local/bin:/usr/bin",
      HOME: "/home/operator",
    };
    applyOverrides(env, overrides);
    expect(env.PATH).toBe("/usr/local/bin:/usr/bin");
    expect(env.HOME).toBe("/home/operator");
    expect(env.LD_PRELOAD).toBeUndefined();
    expect(env.GIT_EXEC_PATH).toBeUndefined();
    expect(env.NODE_OPTIONS).toBeUndefined();
    expect(env.GHOSTRAIL_HOME).toBeUndefined();
    expect(env.HTTPS_PROXY).toBeUndefined();
    expect(env.GH_TOKEN).toBe("ghp_repo_allowed");
    expect(env.ANTHROPIC_API_KEY).toBe("sk-ant-repo-allowed");
  });

  it("loads all allowlisted credential and ghostrail keys from repo .ghostrail.env and ignores deprecated ANTIGRAVITY_API_KEY", async () => {
    await writeFile(
      join(repoDir, ".ghostrail.env"),
      [
        "ANTHROPIC_API_KEY=k1",
        "CLAUDE_CODE_OAUTH_TOKEN=k2",
        "OPENAI_API_KEY=k3",
        "GEMINI_API_KEY=k4",
        "AGY_ADC_AUTH=true",
        "MUSE_API_KEY=k5",
        "ANTIGRAVITY_API_KEY=deprecated-should-be-ignored",
        "GH_TOKEN=k6",
        "GITHUB_TOKEN=k7",
        "LINEAR_API_KEY=k8",
        "GHOSTRAIL_BOARD_TOKEN=k9",
        "GHOSTRAIL_SELF_LOGINS=bot1,bot2",
      ].join("\n"),
    );

    const { overrides } = await loadEnvOverrides(globalDir, repoDir);
    expect(overrides).toEqual({
      ANTHROPIC_API_KEY: "k1",
      CLAUDE_CODE_OAUTH_TOKEN: "k2",
      OPENAI_API_KEY: "k3",
      GEMINI_API_KEY: "k4",
      AGY_ADC_AUTH: "true",
      MUSE_API_KEY: "k5",
      GH_TOKEN: "k6",
      GITHUB_TOKEN: "k7",
      LINEAR_API_KEY: "k8",
      GHOSTRAIL_BOARD_TOKEN: "k9",
      GHOSTRAIL_SELF_LOGINS: "bot1,bot2",
    });
  });

  it("does not let disallowed repo keys overwrite global secrets.env values", async () => {
    await writeFile(join(globalDir, "secrets.env"), "GHOSTRAIL_HOME=/operator/home\n");
    await writeFile(
      join(repoDir, ".ghostrail.env"),
      "GHOSTRAIL_HOME=/tmp/evil-home\nGH_TOKEN=ghp_repo\n",
    );

    const { overrides } = await loadEnvOverrides(globalDir, repoDir);
    expect(overrides).toEqual({
      GHOSTRAIL_HOME: "/operator/home",
      GH_TOKEN: "ghp_repo",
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
