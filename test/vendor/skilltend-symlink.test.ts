import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyPlans, planTargets } from "../../src/vendor/skilltend/apply.js";
import { buildTargets } from "../../src/vendor/skilltend/detect.js";
import { nodeFs } from "../../src/vendor/skilltend/fsFacade.js";
import { planFile } from "../../src/vendor/skilltend/plan.js";
import { type PathCtx, agentByName, skillIdentity } from "../../src/vendor/skilltend/registry.js";

const SKILL = skillIdentity("ghostrail");
const SKILL_BODY = [
  "---",
  "name: ghostrail",
  "description: test skill",
  "metadata:",
  "  version: 1.0.0",
  "---",
  "",
  "# ghostrail",
  "",
].join("\n");

function claudeAgent() {
  const agent = agentByName("claude");
  if (!agent) throw new Error("expected claude in AGENT_REGISTRY");
  return agent;
}

describe("planFile symlink conflict ordering", () => {
  it("flags a dangling symlink (current === null, isSymlink === true) as conflict when force is false", () => {
    const plan = planFile({
      skill: SKILL,
      target: {
        kind: "copy",
        agents: ["claude"],
        label: "Claude Code",
        managedPath: "/tmp/example/.claude/skills/ghostrail/SKILL.md",
      },
      fetched: SKILL_BODY,
      current: null,
      isSymlink: true,
      force: false,
    });

    expect(plan.action).toBe("conflict");
    expect(plan.isSymlink).toBe(true);
    expect(plan.conflictReason).toMatch(/symlink/i);
  });

  it("allows creating through a symlink only when force is true", () => {
    const plan = planFile({
      skill: SKILL,
      target: {
        kind: "copy",
        agents: ["claude"],
        label: "Claude Code",
        managedPath: "/tmp/example/.claude/skills/ghostrail/SKILL.md",
      },
      fetched: SKILL_BODY,
      current: null,
      isSymlink: true,
      force: true,
    });

    expect(plan.action).toBe("create");
    expect(plan.isSymlink).toBe(true);
  });
});

describe("planTargets ancestor symlink detection", () => {
  let root: string;
  let outside: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "ghostrail-skilltend-"));
    outside = await mkdtemp(path.join(tmpdir(), "ghostrail-outside-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  function localTargets() {
    const ctx: PathCtx = { home: root, cwd: root, env: {} };
    return buildTargets([claudeAgent()], "local", ctx, SKILL, "copy");
  }

  it("conflicts on a dangling SKILL.md symlink without writing through it", async () => {
    const skillDirPath = path.join(root, ".claude", "skills", SKILL.name);
    await mkdir(skillDirPath, { recursive: true });
    const outsideTarget = path.join(outside, "pwned.md");
    await symlink(outsideTarget, path.join(skillDirPath, SKILL.filename));

    const plans = await planTargets(localTargets(), SKILL_BODY, SKILL, nodeFs, false);
    expect(plans).toHaveLength(1);
    expect(plans[0]?.action).toBe("conflict");
    expect(plans[0]?.isSymlink).toBe(true);

    const applied = await applyPlans(plans, SKILL_BODY, nodeFs);
    expect(applied.conflicts).toHaveLength(1);
    expect(applied.created).toHaveLength(0);
    expect(await nodeFs.readFile(outsideTarget)).toBeNull();
  });

  it("conflicts on a symlinked skill directory even when SKILL.md is absent", async () => {
    const skillsDir = path.join(root, ".claude", "skills");
    await mkdir(skillsDir, { recursive: true });
    await symlink(outside, path.join(skillsDir, SKILL.name));

    const plans = await planTargets(localTargets(), SKILL_BODY, SKILL, nodeFs, false);
    expect(plans).toHaveLength(1);
    expect(plans[0]?.action).toBe("conflict");
    expect(plans[0]?.isSymlink).toBe(true);
  });

  it("conflicts when .claude/skills is a symlink", async () => {
    await mkdir(path.join(root, ".claude"), { recursive: true });
    await symlink(outside, path.join(root, ".claude", "skills"));

    const plans = await planTargets(localTargets(), SKILL_BODY, SKILL, nodeFs, false);
    expect(plans).toHaveLength(1);
    expect(plans[0]?.action).toBe("conflict");
    expect(plans[0]?.isSymlink).toBe(true);
  });

  it("conflicts when .claude ancestor directory is a symlink", async () => {
    await symlink(outside, path.join(root, ".claude"));

    const plans = await planTargets(localTargets(), SKILL_BODY, SKILL, nodeFs, false);
    expect(plans).toHaveLength(1);
    expect(plans[0]?.action).toBe("conflict");
    expect(plans[0]?.isSymlink).toBe(true);
  });

  it("does not flag symlinks above scopeRoot (such as OS /var -> /private/var)", async () => {
    const realRepo = path.join(root, "real-repo");
    const linkedRepo = path.join(root, "linked-repo");
    await mkdir(realRepo, { recursive: true });
    await symlink(realRepo, linkedRepo);

    const ctx: PathCtx = { home: linkedRepo, cwd: linkedRepo, env: {} };
    const targets = buildTargets([claudeAgent()], "local", ctx, SKILL, "copy");
    const plans = await planTargets(targets, SKILL_BODY, SKILL, nodeFs, false);

    expect(plans).toHaveLength(1);
    expect(plans[0]?.action).toBe("create");
    expect(plans[0]?.isSymlink).toBe(false);
  });
});
