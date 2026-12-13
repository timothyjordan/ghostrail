import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cmdSecretsSetup } from "../../src/cli/commands.js";
import { at } from "../support/at.js";

/**
 * Contract: specs/secrets-setup.spec.md, "Command behavior
 * (`ghostrail secrets-setup`)". The oracle is that section, not the
 * implementation: these tests were written without reading src/cli/commands.ts
 * or src/secrets/.
 */

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    streams: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) },
    out,
    err,
    all: () => out.join("") + err.join(""),
  };
}

/**
 * Known secrets ghostrail must always manage. The spec defines KNOWN_SECRETS as
 * one entry per name in DEFAULT_FORWARD_ENV; these are the names that list is
 * independently required to contain (test/factory/forward-env.test.ts), so they
 * are the names secrets-setup must scaffold.
 */
const REQUIRED_KEYS = [
  "ANTHROPIC_API_KEY",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "AGY_ADC_AUTH",
  "MUSE_API_KEY",
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "LINEAR_API_KEY",
] as const;

/** A value that must never reach a stream, distinctive enough to grep for. */
const SEEDED_VALUE = "sk-ghostrail-leak-canary-4a7f2b9c";

const onPosix = process.platform !== "win32";

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function mode(path: string): Promise<number> {
  return (await stat(path)).mode & 0o777;
}

/** An editor spy that never spawns anything. */
function editorSpy(exitCode = 0) {
  return vi.fn(async (_command: readonly string[], _path: string) => exitCode);
}

describe("cmdSecretsSetup", () => {
  let tmp: string;
  let home: string;
  let secretsPath: string;

  beforeEach(async () => {
    tmp = await mkdtemp(join(tmpdir(), "ghostrail-secrets-setup-"));
    // Deliberately not created: the command owns creating it under --write.
    home = join(tmp, "config", "ghostrail");
    secretsPath = join(home, "secrets.env");
  });

  afterEach(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  describe("preview (no flags)", () => {
    it("reports the resolved path and the keys it would add", async () => {
      const c = capture();
      const launchEditor = editorSpy();

      const code = await cmdSecretsSetup(
        [],
        c.streams,
        { GHOSTRAIL_HOME: home },
        {
          launchEditor,
          isTty: true,
        },
      );

      expect(code).toBe(0);
      expect(c.all()).toContain(secretsPath);
      for (const key of REQUIRED_KEYS) {
        expect(c.all()).toContain(key);
      }
    });

    it("writes no file, creates no directory, and launches no editor", async () => {
      const c = capture();
      const launchEditor = editorSpy();

      const code = await cmdSecretsSetup(
        [],
        c.streams,
        { GHOSTRAIL_HOME: home, VISUAL: "my-editor" },
        { launchEditor, isTty: true },
      );

      expect(code).toBe(0);
      expect(await exists(home)).toBe(false);
      expect(await exists(secretsPath)).toBe(false);
      expect(launchEditor).not.toHaveBeenCalled();
    });
  });

  describe("--write", () => {
    it("creates the secrets file and its parent directory with every known key", async () => {
      const c = capture();

      const code = await cmdSecretsSetup(
        ["--write"],
        c.streams,
        { GHOSTRAIL_HOME: home },
        {
          launchEditor: editorSpy(),
          isTty: false,
        },
      );

      expect(code).toBe(0);
      expect(await exists(home)).toBe(true);
      const content = await readFile(secretsPath, "utf8");
      for (const key of REQUIRED_KEYS) {
        expect(content).toContain(`${key}=`);
      }
    });

    it.skipIf(!onPosix)("writes the file mode 0600 inside a directory mode 0700", async () => {
      const c = capture();

      const code = await cmdSecretsSetup(
        ["--write"],
        c.streams,
        { GHOSTRAIL_HOME: home },
        {
          launchEditor: editorSpy(),
          isTty: false,
        },
      );

      expect(code).toBe(0);
      expect(await mode(secretsPath)).toBe(0o600);
      expect(await mode(home)).toBe(0o700);
    });

    it("writes a file that defines no live variable, only comments", async () => {
      const c = capture();

      await cmdSecretsSetup(
        ["--write"],
        c.streams,
        { GHOSTRAIL_HOME: home },
        {
          launchEditor: editorSpy(),
          isTty: false,
        },
      );

      const lines = (await readFile(secretsPath, "utf8"))
        .split("\n")
        .filter((line) => line.trim() !== "");
      for (const line of lines) {
        expect(line.trimStart().startsWith("#")).toBe(true);
      }
    });

    it("adds nothing on a second run and leaves the file byte-identical", async () => {
      const first = capture();
      await cmdSecretsSetup(
        ["--write"],
        first.streams,
        { GHOSTRAIL_HOME: home },
        {
          launchEditor: editorSpy(),
          isTty: false,
        },
      );
      const afterFirst = await readFile(secretsPath);

      const second = capture();
      const code = await cmdSecretsSetup(
        ["--write"],
        second.streams,
        { GHOSTRAIL_HOME: home },
        {
          launchEditor: editorSpy(),
          isTty: false,
        },
      );
      const afterSecond = await readFile(secretsPath);

      expect(code).toBe(0);
      expect(afterSecond.equals(afterFirst)).toBe(true);
      // Nothing was missing, so the run names no key as added.
      for (const key of REQUIRED_KEYS) {
        expect(second.all()).not.toContain(key);
      }
    });

    it("preserves an existing value verbatim and appends only the missing keys", async () => {
      await mkdir(home, { recursive: true });
      const seeded = `LINEAR_API_KEY=${SEEDED_VALUE}\n`;
      await writeFile(secretsPath, seeded, { mode: 0o600 });

      const c = capture();
      const code = await cmdSecretsSetup(
        ["--write"],
        c.streams,
        { GHOSTRAIL_HOME: home },
        {
          launchEditor: editorSpy(),
          isTty: false,
        },
      );

      expect(code).toBe(0);
      const content = await readFile(secretsPath, "utf8");
      // Append-only: the existing bytes lead the file and the value is untouched.
      expect(content.startsWith(seeded.trimEnd())).toBe(true);
      expect(content).toContain(`LINEAR_API_KEY=${SEEDED_VALUE}`);
      // The mentioned key is not re-added; every other known key now appears.
      expect(content.match(/^\s*#?\s*(?:export\s+)?LINEAR_API_KEY=/gm)).toHaveLength(1);
      for (const key of REQUIRED_KEYS.filter((k) => k !== "LINEAR_API_KEY")) {
        expect(content).toContain(`${key}=`);
      }
    });

    it("leaves an unknown key in the file alone", async () => {
      await mkdir(home, { recursive: true });
      await writeFile(secretsPath, `SOME_OTHER_TOOL_TOKEN=${SEEDED_VALUE}\n`, { mode: 0o600 });

      const c = capture();
      const code = await cmdSecretsSetup(
        ["--write"],
        c.streams,
        { GHOSTRAIL_HOME: home },
        {
          launchEditor: editorSpy(),
          isTty: false,
        },
      );

      expect(code).toBe(0);
      const content = await readFile(secretsPath, "utf8");
      expect(content).toContain(`SOME_OTHER_TOOL_TOKEN=${SEEDED_VALUE}`);
      for (const key of REQUIRED_KEYS) {
        expect(content).toContain(`${key}=`);
      }
    });
  });

  describe("editor launch", () => {
    it("opens the resolved file path in the editor after a successful --write", async () => {
      const c = capture();
      const launchEditor = editorSpy();

      const code = await cmdSecretsSetup(
        ["--write"],
        c.streams,
        { GHOSTRAIL_HOME: home, VISUAL: "my-editor -w" },
        { launchEditor, isTty: true },
      );

      expect(code).toBe(0);
      expect(launchEditor).toHaveBeenCalledTimes(1);
      const [command, path] = at(launchEditor.mock.calls, 0);
      expect(path).toBe(secretsPath);
      expect([...command]).toEqual(["my-editor", "-w"]);
    });

    it("prefers VISUAL over EDITOR", async () => {
      const c = capture();
      const launchEditor = editorSpy();

      await cmdSecretsSetup(
        ["--write"],
        c.streams,
        { GHOSTRAIL_HOME: home, VISUAL: "visual-editor", EDITOR: "editor-editor" },
        { launchEditor, isTty: true },
      );

      expect([...at(launchEditor.mock.calls, 0)[0]]).toEqual(["visual-editor"]);
    });

    it("does not launch the editor when --no-edit is passed, and prints the path", async () => {
      const c = capture();
      const launchEditor = editorSpy();

      const code = await cmdSecretsSetup(
        ["--write", "--no-edit"],
        c.streams,
        { GHOSTRAIL_HOME: home, VISUAL: "my-editor" },
        { launchEditor, isTty: true },
      );

      expect(code).toBe(0);
      expect(launchEditor).not.toHaveBeenCalled();
      expect(c.all()).toContain(secretsPath);
      expect(await exists(secretsPath)).toBe(true);
    });

    it("does not launch the editor when stdin is not a TTY, and prints the path", async () => {
      const c = capture();
      const launchEditor = editorSpy();

      const code = await cmdSecretsSetup(
        ["--write"],
        c.streams,
        { GHOSTRAIL_HOME: home, VISUAL: "my-editor" },
        { launchEditor, isTty: false },
      );

      expect(code).toBe(0);
      expect(launchEditor).not.toHaveBeenCalled();
      expect(c.all()).toContain(secretsPath);
      expect(await exists(secretsPath)).toBe(true);
    });

    it("does not launch the editor when neither VISUAL nor EDITOR is set, and prints the path", async () => {
      const c = capture();
      const launchEditor = editorSpy();

      const code = await cmdSecretsSetup(
        ["--write"],
        c.streams,
        { GHOSTRAIL_HOME: home },
        {
          launchEditor,
          isTty: true,
        },
      );

      expect(code).toBe(0);
      expect(launchEditor).not.toHaveBeenCalled();
      expect(c.all()).toContain(secretsPath);
      expect(await exists(secretsPath)).toBe(true);
    });

    it("does not launch the editor when VISUAL and EDITOR are only whitespace", async () => {
      const c = capture();
      const launchEditor = editorSpy();

      const code = await cmdSecretsSetup(
        ["--write"],
        c.streams,
        { GHOSTRAIL_HOME: home, VISUAL: "", EDITOR: "   " },
        { launchEditor, isTty: true },
      );

      expect(code).toBe(0);
      expect(launchEditor).not.toHaveBeenCalled();
      expect(c.all()).toContain(secretsPath);
    });

    it("still exits 0 when the editor exits non-zero", async () => {
      const c = capture();
      const launchEditor = editorSpy(17);

      const code = await cmdSecretsSetup(
        ["--write"],
        c.streams,
        { GHOSTRAIL_HOME: home, EDITOR: "my-editor" },
        { launchEditor, isTty: true },
      );

      expect(code).toBe(0);
      expect(launchEditor).toHaveBeenCalledTimes(1);
      expect(await exists(secretsPath)).toBe(true);
    });
  });

  describe("never prints a value", () => {
    beforeEach(async () => {
      await mkdir(home, { recursive: true });
      await writeFile(
        secretsPath,
        `LINEAR_API_KEY=${SEEDED_VALUE}\n# GH_TOKEN=\nSOME_OTHER_TOOL_TOKEN="${SEEDED_VALUE}"\n`,
        { mode: 0o600 },
      );
    });

    it("keeps an existing value out of stdout and stderr during preview", async () => {
      const c = capture();

      const code = await cmdSecretsSetup(
        [],
        c.streams,
        { GHOSTRAIL_HOME: home, VISUAL: "my-editor" },
        { launchEditor: editorSpy(), isTty: true },
      );

      expect(code).toBe(0);
      expect(c.out.join("")).not.toContain(SEEDED_VALUE);
      expect(c.err.join("")).not.toContain(SEEDED_VALUE);
    });

    it("keeps an existing value out of stdout and stderr during --write", async () => {
      const c = capture();

      const code = await cmdSecretsSetup(
        ["--write"],
        c.streams,
        { GHOSTRAIL_HOME: home, VISUAL: "my-editor" },
        { launchEditor: editorSpy(), isTty: true },
      );

      expect(code).toBe(0);
      expect(c.out.join("")).not.toContain(SEEDED_VALUE);
      expect(c.err.join("")).not.toContain(SEEDED_VALUE);
      // The value is still in the file; only the streams are clean.
      expect(await readFile(secretsPath, "utf8")).toContain(SEEDED_VALUE);
    });
  });
});
