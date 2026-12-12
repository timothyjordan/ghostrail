import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cmdImage, runInstallOffers } from "../../src/cli/commands.js";
import { renderRegistry } from "../../src/global/registry.js";
import { DEFAULT_FACTORY_IMAGE } from "../../src/image/build.js";
import { at } from "../support/at.js";

/**
 * Contract: specs/install-image-and-secrets.spec.md, "Command behavior". The
 * oracle is that section, not the implementation: these tests were written
 * without reading src/cli/commands.ts, src/cli/prompt.ts, or src/image/build.ts.
 *
 * Nothing here may reach the real world: docker is always a spy, the prompt is
 * always a spy, the editor is always a spy, and GHOSTRAIL_HOME always points at
 * a temp directory.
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

/** A docker spy that never spawns anything. */
function dockerSpy(exitCode = 0) {
  return vi.fn(async (_args: readonly string[]) => exitCode);
}

/** A prompt spy that never reads stdin. */
function askSpy(answer = false) {
  return vi.fn(async (_question: string, _defaultYes: boolean) => answer);
}

/** An editor spy that never spawns anything. */
function editorSpy(exitCode = 0) {
  return vi.fn(async (_command: readonly string[], _path: string) => exitCode);
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** The value docker was handed for a given flag, e.g. the `-f` dockerfile. */
function valueAfter(args: readonly string[], flag: string): string {
  const index = args.indexOf(flag);
  expect(index).toBeGreaterThanOrEqual(0);
  return at(args, index + 1);
}

describe("cmdImage", () => {
  describe("build", () => {
    it("runs docker exactly once with a build of the packaged Dockerfile", async () => {
      const c = capture();
      const runDocker = dockerSpy(0);

      const code = await cmdImage(["build"], c.streams, {
        runDocker,
        ask: askSpy(),
        launchEditor: editorSpy(),
        isTty: false,
      });

      expect(code).toBe(0);
      expect(runDocker).toHaveBeenCalledTimes(1);
      const [args] = at(runDocker.mock.calls, 0);
      const argv = [...args];
      expect(argv).toContain("build");
      expect(argv).toContain("-f");
      expect(argv).toContain("-t");
      expect(argv).toContain(DEFAULT_FACTORY_IMAGE);
      expect(valueAfter(argv, "-f").endsWith("factory.Dockerfile")).toBe(true);
      expect(valueAfter(argv, "-t")).toBe(DEFAULT_FACTORY_IMAGE);
    });

    it("uses the Dockerfile's own docker directory as the build context", async () => {
      const c = capture();
      const runDocker = dockerSpy(0);

      await cmdImage(["build"], c.streams, {
        runDocker,
        ask: askSpy(),
        launchEditor: editorSpy(),
        isTty: false,
      });

      const [args] = at(runDocker.mock.calls, 0);
      const argv = [...args];
      const dockerfile = valueAfter(argv, "-f");
      // The context directory comes last, which is what `docker build` requires.
      const context = at(argv, argv.length - 1);
      expect(dockerfile).toBe(join(context, "factory.Dockerfile"));
      expect(context.endsWith("docker")).toBe(true);
    });

    it("passes --tag through to docker in place of the default", async () => {
      const c = capture();
      const runDocker = dockerSpy(0);

      const code = await cmdImage(["build", "--tag", "my-registry/factory:v9"], c.streams, {
        runDocker,
        ask: askSpy(),
        launchEditor: editorSpy(),
        isTty: false,
      });

      expect(code).toBe(0);
      const [args] = at(runDocker.mock.calls, 0);
      const argv = [...args];
      expect(valueAfter(argv, "-t")).toBe("my-registry/factory:v9");
      expect(argv).not.toContain(DEFAULT_FACTORY_IMAGE);
    });

    it("passes -t through to docker in place of the default", async () => {
      const c = capture();
      const runDocker = dockerSpy(0);

      const code = await cmdImage(["build", "-t", "short-flag:tag"], c.streams, {
        runDocker,
        ask: askSpy(),
        launchEditor: editorSpy(),
        isTty: false,
      });

      expect(code).toBe(0);
      const [args] = at(runDocker.mock.calls, 0);
      const argv = [...args];
      expect(valueAfter(argv, "-t")).toBe("short-flag:tag");
      expect(argv).not.toContain(DEFAULT_FACTORY_IMAGE);
    });

    it("exits 0 and reports the tag it built when docker succeeds", async () => {
      const c = capture();

      const code = await cmdImage(["build", "--tag", "reported:tag"], c.streams, {
        runDocker: dockerSpy(0),
        ask: askSpy(),
        launchEditor: editorSpy(),
        isTty: false,
      });

      expect(code).toBe(0);
      expect(c.all()).toContain("reported:tag");
    });

    it("returns docker's own non-zero exit code and names docker instead of throwing", async () => {
      const c = capture();
      const runDocker = dockerSpy(127);

      const code = await cmdImage(["build"], c.streams, {
        runDocker,
        ask: askSpy(),
        launchEditor: editorSpy(),
        isTty: false,
      });

      expect(code).toBe(127);
      expect(runDocker).toHaveBeenCalledTimes(1);
      expect(c.all().toLowerCase()).toContain("docker");
    });

    it("passes --pull and --no-cache by default to refresh the toolchain", async () => {
      const c = capture();
      const runDocker = dockerSpy(0);

      const code = await cmdImage(["build"], c.streams, {
        runDocker,
        ask: askSpy(),
        launchEditor: editorSpy(),
        isTty: false,
      });

      expect(code).toBe(0);
      const [args] = at(runDocker.mock.calls, 0);
      expect(args).toContain("--pull");
      expect(args).toContain("--no-cache");
    });

    it("omits --pull and --no-cache when --cached is passed", async () => {
      const c = capture();
      const runDocker = dockerSpy(0);

      const code = await cmdImage(["build", "--cached"], c.streams, {
        runDocker,
        ask: askSpy(),
        launchEditor: editorSpy(),
        isTty: false,
      });

      expect(code).toBe(0);
      const [args] = at(runDocker.mock.calls, 0);
      expect(args).not.toContain("--pull");
      expect(args).not.toContain("--no-cache");
    });

    it("accepts `image update` as an alias for `image build`", async () => {
      const c = capture();
      const runDocker = dockerSpy(0);

      const code = await cmdImage(["update", "--tag", "refreshed:v2"], c.streams, {
        runDocker,
        ask: askSpy(),
        launchEditor: editorSpy(),
        isTty: false,
      });

      expect(code).toBe(0);
      expect(runDocker).toHaveBeenCalledTimes(1);
      const [args] = at(runDocker.mock.calls, 0);
      expect(args).toContain("--pull");
      expect(args).toContain("--no-cache");
      expect(valueAfter(args, "-t")).toBe("refreshed:v2");
      expect(c.all()).toContain("built refreshed:v2");
    });

    it("prints toolchain versions returned by inspectImage on build success", async () => {
      const c = capture();
      const runDocker = dockerSpy(0);
      const inspectImage = vi.fn(
        async (_tag: string) => "node v22.14.0\ngh gh version 2.67.0\nclaude 2.1.263 (Claude Code)",
      );

      const code = await cmdImage(["build", "--tag", "checked:v1"], c.streams, {
        runDocker,
        inspectImage,
        ask: askSpy(),
        launchEditor: editorSpy(),
        isTty: false,
      });

      expect(code).toBe(0);
      expect(inspectImage).toHaveBeenCalledTimes(1);
      expect(inspectImage).toHaveBeenCalledWith("checked:v1");
      expect(c.out.join("")).toContain("built checked:v1\n");
      expect(c.out.join("")).toContain("node v22.14.0");
      expect(c.out.join("")).toContain("claude 2.1.263 (Claude Code)");
    });

    it("skips inspectImage when docker build fails", async () => {
      const c = capture();
      const runDocker = dockerSpy(1);
      const inspectImage = vi.fn(async (_tag: string) => "node v22.14.0");

      const code = await cmdImage(["build"], c.streams, {
        runDocker,
        inspectImage,
        ask: askSpy(),
        launchEditor: editorSpy(),
        isTty: false,
      });

      expect(code).toBe(1);
      expect(inspectImage).not.toHaveBeenCalled();
    });

    it("still exits 0 when inspectImage returns undefined", async () => {
      const c = capture();
      const runDocker = dockerSpy(0);
      const inspectImage = vi.fn(async (_tag: string) => undefined);

      const code = await cmdImage(["build"], c.streams, {
        runDocker,
        inspectImage,
        ask: askSpy(),
        launchEditor: editorSpy(),
        isTty: false,
      });

      expect(code).toBe(0);
      expect(inspectImage).toHaveBeenCalledTimes(1);
      expect(c.out.join("")).toContain(`built ${DEFAULT_FACTORY_IMAGE}\n`);
    });

    it("still exits 0 when inspectImage rejects", async () => {
      const c = capture();
      const runDocker = dockerSpy(0);
      const inspectImage = vi.fn(async (_tag: string) => {
        throw new Error("docker run failed");
      });

      const code = await cmdImage(["build"], c.streams, {
        runDocker,
        inspectImage,
        ask: askSpy(),
        launchEditor: editorSpy(),
        isTty: false,
      });

      expect(code).toBe(0);
      expect(inspectImage).toHaveBeenCalledTimes(1);
      expect(c.out.join("")).toContain(`built ${DEFAULT_FACTORY_IMAGE}\n`);
    });
  });

  describe("subcommand dispatch", () => {
    it("exits 1 without running docker on an unknown subcommand", async () => {
      const c = capture();
      const runDocker = dockerSpy(0);

      const code = await cmdImage(["frobnicate"], c.streams, {
        runDocker,
        ask: askSpy(),
        launchEditor: editorSpy(),
        isTty: false,
      });

      expect(code).toBe(1);
      expect(runDocker).not.toHaveBeenCalled();
    });

    it("exits 1 without running docker when no subcommand is given", async () => {
      const c = capture();
      const runDocker = dockerSpy(0);

      const code = await cmdImage([], c.streams, {
        runDocker,
        ask: askSpy(),
        launchEditor: editorSpy(),
        isTty: false,
      });

      expect(code).toBe(1);
      expect(runDocker).not.toHaveBeenCalled();
    });
  });
});

describe("runInstallOffers", () => {
  let tmp: string;
  let home: string;
  let secretsPath: string;

  beforeEach(async () => {
    tmp = await mkdtemp(join(tmpdir(), "ghostrail-install-offers-"));
    // Deliberately not created: an offer that accepts owns creating it.
    home = join(tmp, "config", "ghostrail");
    secretsPath = join(home, "secrets.env");
  });

  afterEach(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  it("never blocks unattended: no prompt, no build, no file when stdin is not a TTY", async () => {
    const c = capture();
    const runDocker = dockerSpy(0);
    const ask = askSpy(true);

    await expect(
      runInstallOffers(
        [],
        c.streams,
        { GHOSTRAIL_HOME: home },
        {
          runDocker,
          ask,
          launchEditor: editorSpy(),
          isTty: false,
        },
      ),
    ).resolves.toBeUndefined();

    expect(ask).not.toHaveBeenCalled();
    expect(runDocker).not.toHaveBeenCalled();
    expect(await exists(secretsPath)).toBe(false);
    expect(await exists(home)).toBe(false);
  });

  it("asks only the secrets offer on a TTY (defaulting to yes) and never prompts for the container image", async () => {
    const c = capture();
    const runDocker = dockerSpy(0);
    const ask = askSpy(false);

    await runInstallOffers(
      [],
      c.streams,
      { GHOSTRAIL_HOME: home },
      {
        runDocker,
        ask,
        launchEditor: editorSpy(),
        isTty: true,
      },
    );

    expect(ask).toHaveBeenCalledTimes(1);
    const calls = ask.mock.calls.map(([question, defaultYes]) => ({ question, defaultYes }));

    const imageCall = calls.find((call) => /image|container/i.test(call.question));
    const secretsCall = calls.find((call) => /secret/i.test(call.question));
    expect(imageCall).toBeUndefined();
    expect(secretsCall).toBeDefined();
    expect(secretsCall?.defaultYes).toBe(true);
    expect(runDocker).not.toHaveBeenCalled();
  });

  it("does nothing when the user declines the secrets offer", async () => {
    const c = capture();
    const runDocker = dockerSpy(0);

    await runInstallOffers(
      [],
      c.streams,
      { GHOSTRAIL_HOME: home },
      {
        runDocker,
        ask: askSpy(false),
        launchEditor: editorSpy(),
        isTty: true,
      },
    );

    expect(runDocker).not.toHaveBeenCalled();
    expect(await exists(secretsPath)).toBe(false);
  });

  it("does not build the container image even when the user accepts prompts on a TTY", async () => {
    const c = capture();
    const runDocker = dockerSpy(0);

    await runInstallOffers(
      [],
      c.streams,
      { GHOSTRAIL_HOME: home },
      {
        runDocker,
        ask: askSpy(true),
        launchEditor: editorSpy(),
        isTty: true,
      },
    );

    expect(runDocker).not.toHaveBeenCalled();
    expect(await exists(secretsPath)).toBe(true);
  });

  it("builds without asking when --image is explicit, even on a TTY", async () => {
    const c = capture();
    const runDocker = dockerSpy(0);
    const ask = askSpy(true);

    await runInstallOffers(
      ["--image", "--no-secrets"],
      c.streams,
      { GHOSTRAIL_HOME: home },
      {
        runDocker,
        ask,
        launchEditor: editorSpy(),
        isTty: true,
      },
    );

    expect(ask).not.toHaveBeenCalled();
    expect(runDocker).toHaveBeenCalledTimes(1);
    const [args] = at(runDocker.mock.calls, 0);
    expect([...args]).toContain("build");
    expect(await exists(secretsPath)).toBe(false);
  });

  it("skips building when both --image and --no-image are passed", async () => {
    const c = capture();
    const runDocker = dockerSpy(0);
    const ask = askSpy(true);

    await runInstallOffers(
      ["--image", "--no-image", "--no-secrets"],
      c.streams,
      { GHOSTRAIL_HOME: home },
      {
        runDocker,
        ask,
        launchEditor: editorSpy(),
        isTty: true,
      },
    );

    expect(ask).not.toHaveBeenCalled();
    expect(runDocker).not.toHaveBeenCalled();
  });

  it("creates the secrets file without asking when --secrets is explicit, even on a TTY", async () => {
    const c = capture();
    const runDocker = dockerSpy(0);
    const ask = askSpy(true);

    await runInstallOffers(
      ["--secrets"],
      c.streams,
      { GHOSTRAIL_HOME: home },
      {
        runDocker,
        ask,
        launchEditor: editorSpy(),
        isTty: true,
      },
    );

    expect(ask).not.toHaveBeenCalled();
    expect(runDocker).not.toHaveBeenCalled();
    expect(await exists(secretsPath)).toBe(true);
  });

  it("neither asks nor acts when both offers are explicitly refused, even on a TTY", async () => {
    const c = capture();
    const runDocker = dockerSpy(0);
    const ask = askSpy(true);

    await runInstallOffers(
      ["--no-image", "--no-secrets"],
      c.streams,
      { GHOSTRAIL_HOME: home },
      {
        runDocker,
        ask,
        launchEditor: editorSpy(),
        isTty: true,
      },
    );

    expect(ask).not.toHaveBeenCalled();
    expect(runDocker).not.toHaveBeenCalled();
    expect(await exists(secretsPath)).toBe(false);
  });

  it("returns normally and still handles the secrets offer when the image build fails", async () => {
    const c = capture();
    const runDocker = dockerSpy(1);

    await expect(
      runInstallOffers(
        ["--image", "--secrets"],
        c.streams,
        { GHOSTRAIL_HOME: home },
        {
          runDocker,
          ask: askSpy(true),
          launchEditor: editorSpy(),
          isTty: false,
        },
      ),
    ).resolves.toBeUndefined();

    expect(runDocker).toHaveBeenCalledTimes(1);
    // A failed optional extra must not abort the rest of the offers.
    expect(await exists(secretsPath)).toBe(true);
  });
});

describe("runInstallOffers: the start offer", () => {
  let tmp: string;
  let home: string;

  /** A registry with `count` ghostrails, written where the offer will look. */
  async function registry(count: number): Promise<void> {
    await mkdir(home, { recursive: true });
    const entries = Array.from({ length: count }, (_, i) => ({
      name: `g${i}`,
      path: `/repos/g${i}`,
      added: "2026-01-01",
      watch: true,
    }));
    await writeFile(join(home, "ghostrails.toml"), renderRegistry(entries), "utf8");
  }

  /** Records that start was called, and never touches a service manager. */
  function startSpy(code = 0) {
    return vi.fn(async (_argv: readonly string[]) => code);
  }

  beforeEach(async () => {
    tmp = await mkdtemp(join(tmpdir(), "ghostrail-start-offer-"));
    home = join(tmp, "config", "ghostrail");
  });

  afterEach(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  it("does not ask at all when no ghostrails are registered", async () => {
    const c = capture();
    const ask = askSpy(true);
    const start = startSpy();

    await runInstallOffers(
      ["--no-image", "--no-secrets"],
      c.streams,
      { GHOSTRAIL_HOME: home },
      {
        ask,
        start,
        isTty: true,
        launchEditor: editorSpy(),
      },
    );

    // A first install has an empty registry; asking would be a question with no
    // good answer.
    expect(ask).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it("does not ask when the registry cannot be parsed", async () => {
    await mkdir(home, { recursive: true });
    await writeFile(join(home, "ghostrails.toml"), "ghostrail = 3\n", "utf8");
    const c = capture();
    const ask = askSpy(true);
    const start = startSpy();

    await runInstallOffers(
      ["--no-image", "--no-secrets"],
      c.streams,
      { GHOSTRAIL_HOME: home },
      {
        ask,
        start,
        isTty: true,
        launchEditor: editorSpy(),
      },
    );

    expect(ask).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it("asks when ghostrails are registered, naming how many, and defaults to no", async () => {
    await registry(2);
    const c = capture();
    const ask = askSpy(false);
    const start = startSpy();

    await runInstallOffers(
      ["--no-image", "--no-secrets"],
      c.streams,
      { GHOSTRAIL_HOME: home },
      {
        ask,
        start,
        isTty: true,
        launchEditor: editorSpy(),
      },
    );

    expect(ask).toHaveBeenCalledTimes(1);
    const [question, defaultYes] = ask.mock.calls[0] ?? [];
    expect(question).toContain("2");
    // Starting background processes that spend money is not a safe default.
    expect(defaultYes).toBe(false);
    expect(start).not.toHaveBeenCalled();
  });

  it("starts them non-interactively when accepted", async () => {
    await registry(1);
    const c = capture();
    const start = startSpy();

    await runInstallOffers(
      ["--no-image", "--no-secrets"],
      c.streams,
      { GHOSTRAIL_HOME: home },
      {
        ask: askSpy(true),
        start,
        isTty: true,
        launchEditor: editorSpy(),
      },
    );

    // The registry already records which should run; an installer is the wrong
    // place to relitigate that, so it must not prompt per ghostrail.
    expect(start).toHaveBeenCalledWith(["--yes"]);
  });

  it("--no-start skips it without asking", async () => {
    await registry(1);
    const c = capture();
    const ask = askSpy(true);
    const start = startSpy();

    await runInstallOffers(
      ["--no-image", "--no-secrets", "--no-start"],
      c.streams,
      { GHOSTRAIL_HOME: home },
      { ask, start, isTty: true, launchEditor: editorSpy() },
    );

    expect(ask).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it("--start accepts without asking, even off a TTY", async () => {
    await registry(1);
    const c = capture();
    const ask = askSpy(false);
    const start = startSpy();

    await runInstallOffers(
      ["--no-image", "--no-secrets", "--start"],
      c.streams,
      { GHOSTRAIL_HOME: home },
      { ask, start, isTty: false, launchEditor: editorSpy() },
    );

    expect(ask).not.toHaveBeenCalled();
    expect(start).toHaveBeenCalledWith(["--yes"]);
  });

  it("never asks off a TTY, and never starts anything", async () => {
    await registry(3);
    const c = capture();
    const ask = askSpy(true);
    const start = startSpy();

    await runInstallOffers(
      ["--no-image", "--no-secrets"],
      c.streams,
      { GHOSTRAIL_HOME: home },
      {
        ask,
        start,
        isTty: false,
        launchEditor: editorSpy(),
      },
    );

    expect(ask).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it("reports a failed start and still resolves, so the install is not a failure", async () => {
    await registry(1);
    const c = capture();

    await expect(
      runInstallOffers(
        ["--no-image", "--no-secrets", "--start"],
        c.streams,
        {
          GHOSTRAIL_HOME: home,
        },
        { ask: askSpy(true), start: startSpy(1), isTty: true, launchEditor: editorSpy() },
      ),
    ).resolves.toBeUndefined();

    expect(c.err.join("")).toContain("ghostrail start");
  });
});
