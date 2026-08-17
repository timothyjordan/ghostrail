import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ContainerBackend } from "../../src/backend/container.js";
import { CONTAINER_WORKDIR } from "../../src/backend/docker.js";
import { spawnCollect } from "../../src/backend/proc.js";
import type { ProvisionSpec, Workspace } from "../../src/backend/types.js";
import { at } from "../support/at.js";
import { makeTestRepo } from "../support/repo.js";

/**
 * TJ-1515, from `specs/container-safe-directory.spec.md`.
 *
 * The container image runs as root (uid 0) while `docker cp` preserves the host
 * user's ownership on the copied-in repo, so git's `safe.directory` protection
 * refuses to touch {@link CONTAINER_WORKDIR} ("detected dubious ownership").
 * `provision` must run `git config --system --add safe.directory <workdir>` after
 * the copy and before it returns, so the gate and the publisher can reach for git
 * immediately. When the image has no git at all, the config is skipped and
 * provision still succeeds.
 *
 * These are real-container tests: the contract is the state of a live container's
 * git config, which no unit seam can observe. The whole suite skips when no
 * Docker daemon is reachable.
 */
const dockerAvailable = await ContainerBackend.isAvailable();
const suite = dockerAvailable ? describe : describe.skip;

/** Container work is slow; provisioning plus a few execs fits inside this. */
const TEST_TIMEOUT_MS = 180_000;

/**
 * The step under test runs git *inside* the container, so observing the positive
 * case needs an image that has git, and the conformance default (`alpine:3`) has
 * none. Build the smallest image that satisfies the spec's premises: git present,
 * running as root.
 */
const GIT_IMAGE = "ghostrail-test-git:local";

/** An image with only a shell, the case the spec says provision must tolerate. */
const NO_GIT_IMAGE = "alpine:3";

async function buildGitImage(): Promise<void> {
  const context = await mkdtemp(join(tmpdir(), "ghostrail-gitimage-"));
  try {
    await writeFile(join(context, "Dockerfile"), "FROM alpine:3\nRUN apk add --no-cache git\n");
    const built = await spawnCollect(["docker", "build", "-t", GIT_IMAGE, context]);
    if (built.exitCode !== 0) {
      throw new Error(`building ${GIT_IMAGE} failed: ${built.stderr.trim()}`);
    }
  } finally {
    await rm(context, { recursive: true, force: true });
  }
}

suite("container backend safe.directory", () => {
  let source: string;
  let backend: ContainerBackend;
  const provisioned: Workspace[] = [];

  const spec = (branch: string, image = GIT_IMAGE): ProvisionSpec => ({
    repoPath: source,
    baseBranch: "main",
    branch,
    image,
  });

  /** Provision and register for teardown, so a failed assertion still cleans up. */
  const provision = async (branch: string, image?: string): Promise<Workspace> => {
    const ws = await backend.provision(spec(branch, image));
    provisioned.push(ws);
    return ws;
  };

  /** Every `safe.directory` value in the container's system-scoped git config. */
  const systemSafeDirs = async (ws: Workspace): Promise<string[]> => {
    const result = await backend.exec(ws, [
      "git",
      "config",
      "--system",
      "--get-all",
      "safe.directory",
    ]);
    return result.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  };

  beforeAll(async () => {
    await buildGitImage();
  }, TEST_TIMEOUT_MS);

  beforeEach(async () => {
    source = await makeTestRepo();
    backend = new ContainerBackend();
  });

  afterEach(async () => {
    // Always tear down: a leaked container is a real cost on a developer machine.
    while (provisioned.length > 0) {
      const ws = provisioned.pop();
      if (ws) await backend.teardown(ws);
    }
    await rm(source, { recursive: true, force: true });
  });

  afterAll(async () => {
    // Leave no test image behind; the layer cache still makes a rebuild quick.
    await spawnCollect(["docker", "rmi", "-f", GIT_IMAGE]);
  }, TEST_TIMEOUT_MS);

  it(
    "records the workdir as safe by the time provision returns",
    async () => {
      const ws = await provision("work/safe-dir");
      // Nothing between provision and this read touches git config, so the value
      // can only have come from provision itself. That is the ordering the spec
      // calls load-bearing: it cannot be deferred to the first exec, because the
      // gate and the publisher both reach for git right away.
      expect(await systemSafeDirs(ws)).toContain(CONTAINER_WORKDIR);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "scopes the config to --system, where a redirected HOME cannot hide it",
    async () => {
      const ws = await provision("work/safe-dir-system");
      expect(await systemSafeDirs(ws)).toContain(CONTAINER_WORKDIR);

      // A --global write would land under the HOME the agent runs with (pointed at
      // the staged Claude profile), so nothing would read it. The workdir must be
      // in the system config instead of there.
      const global = await backend.exec(ws, [
        "git",
        "config",
        "--global",
        "--get-all",
        "safe.directory",
      ]);
      expect(global.stdout).not.toContain(CONTAINER_WORKDIR);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "trusts exactly the workdir and not the '*' wildcard",
    async () => {
      const ws = await provision("work/safe-dir-precise");
      const values = await systemSafeDirs(ws);
      // '*' would disable ownership checking for every repository in the
      // container; the one path ghostrail copies in is sufficient.
      expect(values).not.toContain("*");
      expect([...new Set(values)]).toEqual([CONTAINER_WORKDIR]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "faces a real ownership mismatch, so the suite cannot pass vacuously",
    async () => {
      const ws = await provision("work/safe-dir-premise");

      const whoami = await backend.exec(ws, ["id", "-u"]);
      expect(whoami.exitCode).toBe(0);
      const containerUid = at(whoami.stdout.trim().split("\n"), 0);
      expect(containerUid).toBe("0");

      const owner = await backend.exec(ws, ["stat", "-c", "%u", `${CONTAINER_WORKDIR}/.git`]);
      expect(owner.exitCode).toBe(0);
      const repoUid = at(owner.stdout.trim().split("\n"), 0);

      // This mismatch IS the hazard safe.directory answers. If these two uids ever
      // match, `docker cp` no longer preserves host ownership (or the image stops
      // running as root), the dubious-ownership failure cannot happen, and this
      // whole suite should be revisited rather than kept as a passing formality.
      expect(repoUid).not.toBe(containerUid);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "lets a plain git command run in the workdir",
    async () => {
      const ws = await provision("work/safe-dir-status");
      const result = await backend.exec(ws, ["git", "status", "--porcelain"]);
      expect(result.stderr).not.toContain("dubious ownership");
      expect(result.exitCode).toBe(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "lets the publish step's exact failing command run in the workdir",
    async () => {
      const ws = await provision("work/safe-dir-add");
      // Verbatim from the bug report, passed as argv rather than a shell string so
      // the pathspec magic reaches git unmangled:
      //   git add -A -- . :(exclude).ghostrail
      const result = await backend.exec(ws, [
        "git",
        "add",
        "-A",
        "--",
        ".",
        ":(exclude).ghostrail",
      ]);
      expect(result.stderr).not.toContain("dubious ownership");
      expect(result.exitCode).toBe(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "provisions an image with no git instead of refusing it",
    async () => {
      // An image is only required to provide a shell: the clone happens on the
      // host and is copied in. With no git in the container there is nothing that
      // could hit the ownership check, so the config is skipped and provision
      // still succeeds. Refusing here would break a backend that otherwise works.
      const ws = await provision("work/safe-dir-no-git", NO_GIT_IMAGE);
      expect(ws.branch).toBe("work/safe-dir-no-git");

      const marker = await backend.exec(ws, ["cat", "MARKER.txt"]);
      expect(marker.exitCode).toBe(0);
      expect(marker.stdout).toContain("hello");
    },
    TEST_TIMEOUT_MS,
  );
});
