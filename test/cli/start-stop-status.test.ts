// Integration tests for `ghostrail start` / `stop` / `status`, from
// specs/ghostrail-start.spec.md. The pure unit rendering has its own generated
// suites under test/service; what these cover is the command wiring, and in
// particular the two decisions that are easy to get backwards: which command
// owns the `watch` flag, and what happens with no service manager.
//
// Nothing here touches a real service manager, and that is load-bearing rather
// than tidy. An earlier version of this file let the commands reach the real
// systemctl: it installed and ENABLED four user services on the developer's
// machine, crash-looping against the temp dirs these tests had just deleted.
// Every case drives a fake ServiceManager instead, and the suite also redirects
// XDG_CONFIG_HOME so the unit directory cannot fall back to the real ~/.config.

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cmdStart, cmdStatus, cmdStop } from "../../src/cli/commands.js";
import {
  type Ghostrail,
  REGISTRY_FILE,
  parseRegistry,
  renderRegistry,
} from "../../src/global/registry.js";
import type { ManagerKind, ServiceManager } from "../../src/service/index.js";

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    streams: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) },
    text: () => out.join(""),
    errText: () => err.join(""),
    all: () => out.join("") + err.join(""),
  };
}

/** Records what a command asked the manager to do, and does none of it. */
function fakeManager(kind: ManagerKind = "systemd") {
  const calls = {
    installed: [] as string[],
    enabled: [] as string[],
    disabled: [] as string[],
    removed: [] as string[],
  };
  const manager: ServiceManager = {
    kind: async () => kind,
    install: async (spec) => {
      const unit = `unit-${spec.name}.service`;
      calls.installed.push(unit);
      return { outcome: "written", unit, file: `/fake/${unit}` };
    },
    installRaw: async (unit) => {
      calls.installed.push(unit);
      return "written";
    },
    enable: async (unit) => {
      calls.enabled.push(unit);
      return undefined;
    },
    disable: async (unit) => {
      calls.disabled.push(unit);
      return undefined;
    },
    remove: async (unit) => {
      calls.removed.push(unit);
    },
    states: async (units) => new Map(units.map((u) => [u, "active"])),
  };
  return { manager, calls };
}

let home: string;
let repoA: string;
let repoB: string;

/** A registry with two ghostrails, both pointing at real repos. */
async function writeRegistryFile(entries: readonly Ghostrail[]): Promise<void> {
  await writeFile(join(home, REGISTRY_FILE), renderRegistry(entries), "utf8");
}

async function readEntries(): Promise<Ghostrail[]> {
  return parseRegistry(await readFile(join(home, REGISTRY_FILE), "utf8")) as Ghostrail[];
}

const env = () => ({ GHOSTRAIL_HOME: home }) as NodeJS.ProcessEnv;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "ghostrail-start-home-"));
  repoA = await mkdtemp(join(tmpdir(), "ghostrail-start-a-"));
  repoB = await mkdtemp(join(tmpdir(), "ghostrail-start-b-"));
  for (const repo of [repoA, repoB]) {
    await writeFile(join(repo, "ghostrail.toml"), "# a ghostrail\n", "utf8");
  }
});

afterEach(async () => {
  for (const dir of [home, repoA, repoB]) await rm(dir, { recursive: true, force: true });
});

describe("start: the selection is the watch flag", () => {
  it("writes --name choices back to the registry, switching the others off", async () => {
    await writeRegistryFile([
      { name: "alpha", path: repoA, added: "2026-01-01", watch: false },
      { name: "beta", path: repoB, added: "2026-01-01", watch: true },
    ]);

    await cmdStart(
      ["--name", "alpha"],
      capture().streams,
      env(),
      undefined,
      false,
      fakeManager().manager,
    );

    const after = await readEntries();
    expect(after.find((e) => e.name === "alpha")?.watch).toBe(true);
    expect(after.find((e) => e.name === "beta")?.watch).toBe(false);
  });

  it("--all marks every ghostrail as watched", async () => {
    await writeRegistryFile([
      { name: "alpha", path: repoA, added: "2026-01-01", watch: false },
      { name: "beta", path: repoB, added: "2026-01-01", watch: false },
    ]);

    await cmdStart(["--all"], capture().streams, env(), undefined, false, fakeManager().manager);

    expect((await readEntries()).every((e) => e.watch)).toBe(true);
  });

  it("keeps the registry's own order and every other field", async () => {
    const entries: Ghostrail[] = [
      { name: "beta", path: repoB, added: "2020-02-02", watch: false },
      { name: "alpha", path: repoA, added: "2019-01-01", watch: false },
    ];
    await writeRegistryFile(entries);

    await cmdStart(
      ["--name", "alpha"],
      capture().streams,
      env(),
      undefined,
      false,
      fakeManager().manager,
    );

    const after = await readEntries();
    expect(after.map((e) => e.name)).toEqual(["beta", "alpha"]);
    expect(after.map((e) => e.added)).toEqual(["2020-02-02", "2019-01-01"]);
  });

  it("fails, and changes nothing, when a named ghostrail is not registered", async () => {
    await writeRegistryFile([{ name: "alpha", path: repoA, added: "2026-01-01", watch: false }]);
    const cap = capture();

    const code = await cmdStart(
      ["--name", "nope"],
      cap.streams,
      env(),
      undefined,
      false,
      fakeManager().manager,
    );

    expect(code).toBe(1);
    expect(cap.errText()).toContain("nope");
    expect((await readEntries())[0]?.watch).toBe(false);
  });

  it("does not mutate registry.toml when the host has no systemd manager", async () => {
    await writeRegistryFile([{ name: "alpha", path: repoA, added: "2026-01-01", watch: false }]);
    const cap = capture();
    const { manager } = fakeManager();
    manager.kind = async () => "launchd";

    const code = await cmdStart(["--all"], cap.streams, env(), undefined, false, manager);

    expect(code).toBe(1);
    expect(cap.errText()).toContain("launchd");
    expect((await readEntries())[0]?.watch).toBe(false);
  });
});

describe("stop: never changes what should be running", () => {
  it("leaves every watch flag exactly as it found it", async () => {
    await writeRegistryFile([
      { name: "alpha", path: repoA, added: "2026-01-01", watch: true },
      { name: "beta", path: repoB, added: "2026-01-01", watch: false },
    ]);

    await cmdStop(["--all"], capture().streams, env(), fakeManager().manager);

    const after = await readEntries();
    // "not running right now" and "should not be running" are different
    // statements, and only the operator makes the second one.
    expect(after.map((e) => e.watch)).toEqual([true, false]);
  });

  it("warns that a stop can take minutes before it starts waiting", async () => {
    await writeRegistryFile([{ name: "alpha", path: repoA, added: "2026-01-01", watch: true }]);
    const cap = capture();

    await cmdStop(["--all"], cap.streams, env(), fakeManager().manager);

    expect(cap.text()).toMatch(/minutes/);
  });

  it("says there is nothing to stop rather than failing", async () => {
    await writeRegistryFile([{ name: "alpha", path: repoA, added: "2026-01-01", watch: false }]);
    const cap = capture();

    const code = await cmdStop([], cap.streams, env(), fakeManager().manager);

    expect(code).toBe(0);
    expect(cap.text()).toContain("nothing to stop");
  });
});

describe("status: reports desired state alongside actual", () => {
  it("shows the watch flag for each ghostrail", async () => {
    await writeRegistryFile([
      { name: "alpha", path: repoA, added: "2026-01-01", watch: true },
      { name: "beta", path: repoB, added: "2026-01-01", watch: false },
    ]);
    const cap = capture();

    expect(await cmdStatus([], cap.streams, env(), fakeManager().manager)).toBe(0);
    expect(cap.text()).toContain("alpha");
    expect(cap.text()).toContain("beta");
    expect(cap.text()).toMatch(/watch/);
    expect(cap.text()).toMatch(/off/);
  });

  it("flags a ghostrail whose path no longer resolves", async () => {
    await rm(repoB, { recursive: true, force: true });
    await writeRegistryFile([{ name: "beta", path: repoB, added: "2026-01-01", watch: true }]);
    const cap = capture();

    await cmdStatus([], cap.streams, env(), fakeManager().manager);

    expect(cap.text()).toContain("missing");
  });
});

describe("an empty or unreadable registry", () => {
  it("start says how to register one, and succeeds", async () => {
    const cap = capture();
    const code = await cmdStart([], cap.streams, env(), undefined, false, fakeManager().manager);
    expect(code).toBe(0);
    expect(cap.text()).toContain("no ghostrails registered yet");
  });

  it("status fails loudly on a registry that cannot be parsed", async () => {
    await writeFile(join(home, REGISTRY_FILE), "ghostrail = 3\n", "utf8");
    const cap = capture();

    const code = await cmdStatus([], cap.streams, env(), fakeManager().manager);

    expect(code).toBe(1);
    expect(cap.errText()).toContain("cannot parse");
  });
});
