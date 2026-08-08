// Spec-only tests for the skilltend white-label engine.
//
// Independence barrier: every expectation below is derived from the written
// specification of the engine (a white-label installer for ONE injected agent
// skill), never from the implementation. The central property under test is
// that the skill's identity is injected: no product name may be baked into
// path building, target detection, or planning. Each identity-sensitive case
// therefore runs the same call twice with two different identities and asserts
// the output tracks whichever identity was handed in.
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildTargets, explicitTarget } from "../../src/vendor/skilltend/detect.js";
import { parseSkillName, parseSkillVersion } from "../../src/vendor/skilltend/frontmatter.js";
import { skillDir, skillFile } from "../../src/vendor/skilltend/paths.js";
import { planFile } from "../../src/vendor/skilltend/plan.js";
import {
  AGENT_REGISTRY,
  type AgentEntry,
  type PathCtx,
  agentByName,
  skillIdentity,
} from "../../src/vendor/skilltend/registry.js";

// Two unrelated identities. `ghostrail` is the product that currently vendors
// the engine; `zzz-other` is deliberately foreign to it. Anything that only
// works for the first name is a hardcoded product name.
const A = "ghostrail";
const B = "zzz-other";

// Fully injected context so nothing depends on the real machine.
const ctx: PathCtx = { home: "/home/u", cwd: "/repo", env: {} };

function agent(name: string): AgentEntry {
  const a = agentByName(name);
  if (!a) throw new Error(`fixture requires agent ${name} in AGENT_REGISTRY`);
  return a;
}

/** Every string anywhere inside a value, so a target can be inspected without
 *  assuming the name of the field that carries its agent keys. */
function stringsIn(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) stringsIn(v, out);
  else if (value && typeof value === "object")
    for (const v of Object.values(value)) stringsIn(v, out);
  return out;
}

describe("skillIdentity", () => {
  it("returns the name it was given", () => {
    expect(skillIdentity(A)).toEqual({ name: A, filename: "SKILL.md" });
    expect(skillIdentity(B)).toEqual({ name: B, filename: "SKILL.md" });
  });

  it("defaults the filename to SKILL.md and honours an override", () => {
    expect(skillIdentity(A).filename).toBe("SKILL.md");
    expect(skillIdentity(A, "OTHER.md")).toEqual({ name: A, filename: "OTHER.md" });
  });
});

describe("paths: skillFile / skillDir track the injected identity", () => {
  const skillsDir = path.join("/home/u", ".claude", "skills");

  it.each([A, B])("skillFile places %s under its own directory", (name) => {
    const skill = skillIdentity(name);
    expect(skillFile(skillsDir, skill)).toBe(path.join(skillsDir, name, "SKILL.md"));
  });

  it.each([A, B])("skillDir is <skillsDir>/<name> for %s", (name) => {
    expect(skillDir(skillsDir, skillIdentity(name))).toBe(path.join(skillsDir, name));
  });

  it("uses the identity's filename, not a fixed SKILL.md", () => {
    const skill = skillIdentity(B, "AGENT.md");
    expect(skillFile(skillsDir, skill)).toBe(path.join(skillsDir, B, "AGENT.md"));
  });

  it("never leaks one identity's name into another identity's paths", () => {
    const forB = skillFile(skillsDir, skillIdentity(B));
    const dirB = skillDir(skillsDir, skillIdentity(B));
    expect(forB).not.toContain(A);
    expect(dirB).not.toContain(A);
    // ...and the two identities genuinely produce different output.
    expect(forB).not.toBe(skillFile(skillsDir, skillIdentity(A)));
    expect(dirB).not.toBe(skillDir(skillsDir, skillIdentity(A)));
  });

  it("works for every agent's global skills dir", () => {
    for (const a of AGENT_REGISTRY) {
      const dir = a.globalSkillsDir(ctx);
      expect(skillFile(dir, skillIdentity(B))).toBe(path.join(dir, B, "SKILL.md"));
    }
  });
});

describe("detect: buildTargets", () => {
  it.each([A, B])("copy targets point at skillFile for identity %s", (name) => {
    const skill = skillIdentity(name);
    const agents = [agent("claude"), agent("cursor")];
    const targets = buildTargets(agents, "global", ctx, skill, "copy");

    expect(targets).toHaveLength(2);
    for (const t of targets) expect(t.kind).toBe("copy");

    const managed = targets.map((t) => t.managedPath).sort();
    expect(managed).toEqual(
      [
        skillFile(agent("claude").globalSkillsDir(ctx), skill),
        skillFile(agent("cursor").globalSkillsDir(ctx), skill),
      ].sort(),
    );
  });

  it("defaults the method to copy", () => {
    const skill = skillIdentity(A);
    const agents = [agent("claude")];
    expect(buildTargets(agents, "global", ctx, skill)).toEqual(
      buildTargets(agents, "global", ctx, skill, "copy"),
    );
  });

  it("produces different targets for different identities, same agents", () => {
    const agents = [agent("claude"), agent("cursor")];
    const forA = buildTargets(agents, "global", ctx, skillIdentity(A), "copy");
    const forB = buildTargets(agents, "global", ctx, skillIdentity(B), "copy");

    for (const t of forB) {
      expect(t.managedPath).toContain(B);
      expect(t.managedPath).not.toContain(A);
    }
    expect(forB.map((t) => t.managedPath)).not.toEqual(forA.map((t) => t.managedPath));
  });

  it("honours the identity for local scope too", () => {
    const skill = skillIdentity(B);
    const targets = buildTargets([agent("cursor")], "local", ctx, skill, "copy");
    expect(targets).toHaveLength(1);
    expect(targets[0]?.kind).toBe("copy");
    expect(targets[0]?.managedPath).toBe(
      path.join(ctx.cwd, ...agent("cursor").localDir.split("/"), B, "SKILL.md"),
    );
  });

  it("dedupes agents that share a destination into one target listing both keys", () => {
    const skill = skillIdentity(B);
    // `cline` and `zed` both install globally into the shared ~/.agents/skills.
    const cline = agent("cline");
    const zed = agent("zed");
    expect(cline.globalSkillsDir(ctx)).toBe(zed.globalSkillsDir(ctx));

    const targets = buildTargets([cline, zed], "global", ctx, skill, "copy");
    expect(targets).toHaveLength(1);
    expect(targets[0]?.managedPath).toBe(skillFile(cline.globalSkillsDir(ctx), skill));
    expect(stringsIn(targets[0])).toEqual(expect.arrayContaining(["cline", "zed"]));
  });

  it("emits one target per distinct destination across the whole registry", () => {
    const skill = skillIdentity(B);
    const targets = buildTargets(AGENT_REGISTRY, "global", ctx, skill, "copy");
    const expected = new Set(AGENT_REGISTRY.map((a) => skillFile(a.globalSkillsDir(ctx), skill)));

    expect(new Set(targets.map((t) => t.managedPath))).toEqual(expected);
    expect(targets).toHaveLength(expected.size);
    // Every agent key is accounted for by exactly one target.
    const keys = targets.flatMap((t) => stringsIn(t));
    for (const a of AGENT_REGISTRY) expect(keys).toContain(a.name);
  });
});

describe("detect: explicitTarget", () => {
  it.each([A, B])("returns a copy target at skillFile(dir) for identity %s", (name) => {
    const skill = skillIdentity(name);
    const dir = "/opt/shared/skills";
    const t = explicitTarget(dir, ctx, skill);
    expect(t.kind).toBe("copy");
    expect(t.managedPath).toBe(skillFile(dir, skill));
  });

  it("tracks the identity rather than a hardcoded product name", () => {
    const dir = "/opt/shared/skills";
    const forA = explicitTarget(dir, ctx, skillIdentity(A));
    const forB = explicitTarget(dir, ctx, skillIdentity(B));
    expect(forB.managedPath).toContain(B);
    expect(forB.managedPath).not.toContain(A);
    expect(forB.managedPath).not.toBe(forA.managedPath);
  });
});

describe("frontmatter: parseSkillName", () => {
  it("reads the top-level name from fenced frontmatter", () => {
    expect(parseSkillName(`---\nname: ${A}\ndescription: x\n---\nbody\n`)).toBe(A);
    expect(parseSkillName(`---\nname: ${B}\ndescription: x\n---\nbody\n`)).toBe(B);
  });

  it("strips surrounding double and single quotes", () => {
    expect(parseSkillName('---\nname: "quoted-name"\n---\n')).toBe("quoted-name");
    expect(parseSkillName("---\nname: 'quoted-name'\n---\n")).toBe("quoted-name");
  });

  it("tolerates a leading BOM", () => {
    expect(parseSkillName(`﻿---\nname: ${B}\n---\nbody\n`)).toBe(B);
  });

  it("returns null when there is no frontmatter", () => {
    expect(parseSkillName("no frontmatter here\nname: sneaky\n")).toBeNull();
    expect(parseSkillName("")).toBeNull();
  });

  it("returns null when frontmatter has no name", () => {
    expect(parseSkillName("---\ndescription: x\n---\nbody\n")).toBeNull();
  });
});

describe("frontmatter: parseSkillVersion", () => {
  it("reads version nested under metadata", () => {
    expect(parseSkillVersion(`---\nname: ${A}\nmetadata:\n  version: 1.2.3\n---\n`)).toBe("1.2.3");
  });

  it("returns null when there is no version at all", () => {
    expect(parseSkillVersion(`---\nname: ${A}\nmetadata:\n  author: x\n---\n`)).toBeNull();
    expect(parseSkillVersion(`---\nname: ${A}\n---\n`)).toBeNull();
    expect(parseSkillVersion("plain text")).toBeNull();
  });

  it("ignores a top-level version outside the metadata block", () => {
    expect(parseSkillVersion(`---\nname: ${A}\nversion: 9.9.9\n---\n`)).toBeNull();
  });

  it("stops at the first non-indented line, so a later top-level version is not returned", () => {
    const content = `---\nname: ${A}\nmetadata:\n  author: x\ndescription: y\nversion: 9.9.9\n---\n`;
    expect(parseSkillVersion(content)).toBeNull();
  });
});

describe("plan: ownership is decided by the injected identity", () => {
  const dir = "/opt/shared/skills";
  // One and the same on-disk file for every case below: its frontmatter name is `A`.
  const currentDoc = `---\nname: ${A}\ndescription: installed skill\nmetadata:\n  version: 1.0.0\n---\nold body\n`;
  const fetchedDoc = `---\nname: ${A}\ndescription: installed skill\nmetadata:\n  version: 2.0.0\n---\nnew body\n`;

  function plan(name: string, force = false) {
    const skill = skillIdentity(name);
    return planFile({
      skill,
      target: explicitTarget(dir, ctx, skill),
      fetched: fetchedDoc,
      current: currentDoc,
      isSymlink: false,
      force,
    });
  }

  it("treats a file whose frontmatter name matches the identity as ours", () => {
    expect(plan(A).action).not.toMatch(/conflict/i);
  });

  it("treats the very same file as foreign under a different identity", () => {
    expect(plan(B).action).toMatch(/conflict/i);
  });

  it("yields two different outcomes purely because of the injected identity", () => {
    expect(plan(A).action).not.toBe(plan(B).action);
  });

  it("force overrides the foreign-file conflict", () => {
    expect(plan(B, true).action).not.toMatch(/conflict/i);
  });

  it("does not conflict on our own file when the content is already identical", () => {
    const skill = skillIdentity(A);
    const result = planFile({
      skill,
      target: explicitTarget(dir, ctx, skill),
      fetched: currentDoc,
      current: currentDoc,
      isSymlink: false,
      force: false,
    });
    expect(result.action).not.toMatch(/conflict/i);
  });

  it("distinguishes updating our file from leaving it alone", () => {
    const skill = skillIdentity(A);
    const target = explicitTarget(dir, ctx, skill);
    const base = { skill, target, isSymlink: false, force: false };
    const changed = planFile({ ...base, fetched: fetchedDoc, current: currentDoc });
    const identical = planFile({ ...base, fetched: currentDoc, current: currentDoc });
    expect(changed.action).not.toBe(identical.action);
  });

  it("plans against the path built from the identity", () => {
    const skill = skillIdentity(B);
    const target = explicitTarget(dir, ctx, skill);
    const result = planFile({
      skill,
      target,
      fetched: fetchedDoc,
      current: null,
      isSymlink: false,
      force: false,
    });
    expect(result.action).not.toMatch(/conflict/i);
    expect(stringsIn(result)).toContain(skillFile(dir, skill));
    expect(stringsIn(result).join("\n")).not.toContain(A);
  });
});
