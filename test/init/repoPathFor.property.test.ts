import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { repoPathFor } from "../../src/init/drift.js";
import type { PromptPaths, PromptRole } from "../../src/init/drift.js";

/**
 * Oracle: specs/template-update.spec.md, "Pairing a template file with the
 * repo's copy", plus the `repoPathFor` doc comment.
 *
 * - a template file named as a prompt is compared against the repo's path for
 *   the SAME ROLE
 * - anything else keeps its own relative path
 * - a role the repo does not configure at all yields undefined (that stage is
 *   deliberately not enabled)
 */

const ROLES: PromptRole[] = ["agent", "respond", "triage"];

const segmentArb = fc
  .array(fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz0123456789-".split("")), {
    minLength: 1,
    maxLength: 8,
  })
  .map((cs) => cs.join(""));

const pathArb = fc
  .array(segmentArb, { minLength: 1, maxLength: 3 })
  .map((parts) => `${parts.join("/")}.md`);

/** Distinct paths, so no two roles ever share one (the spec does not cover that). */
const distinctPathsArb = (count: number) =>
  fc.uniqueArray(pathArb, { minLength: count, maxLength: count });

const rolesSubsetArb = fc.subarray(ROLES);

const configFrom = (roles: PromptRole[], paths: string[]): PromptPaths => {
  const config: PromptPaths = {};
  roles.forEach((role, i) => {
    config[role] = paths[i];
  });
  return config;
};

/** Arbitrary, possibly nonsensical configs: used only for the "never throws" law. */
const looseConfigArb = fc.record(
  { agent: fc.string(), respond: fc.string(), triage: fc.string() },
  { requiredKeys: [] },
);

describe("repoPathFor: properties", () => {
  it("never throws for any string inputs, and returns undefined or a string", () => {
    fc.assert(
      fc.property(fc.string(), looseConfigArb, looseConfigArb, (rel, template, repo) => {
        const result = repoPathFor(rel, template, repo);
        expect(result === undefined || typeof result === "string").toBe(true);
      }),
    );
  });

  it("returns undefined or a non-empty path for non-empty inputs", () => {
    fc.assert(
      fc.property(
        pathArb,
        distinctPathsArb(3),
        rolesSubsetArb,
        distinctPathsArb(3),
        rolesSubsetArb,
        (rel, tPaths, tRoles, rPaths, rRoles) => {
          const result = repoPathFor(rel, configFrom(tRoles, tPaths), configFrom(rRoles, rPaths));
          if (result !== undefined) {
            expect(typeof result).toBe("string");
            expect(result.length).toBeGreaterThan(0);
          }
        },
      ),
    );
  });

  it("round-trips any path the template does not name as a prompt", () => {
    fc.assert(
      fc.property(
        pathArb,
        distinctPathsArb(3),
        rolesSubsetArb,
        distinctPathsArb(3),
        rolesSubsetArb,
        (rel, tPaths, tRoles, rPaths, rRoles) => {
          const template = configFrom(tRoles, tPaths);
          fc.pre(!Object.values(template).includes(rel));

          expect(repoPathFor(rel, template, configFrom(rRoles, rPaths))).toBe(rel);
        },
      ),
    );
  });

  it("maps a template prompt to the repo's path for the same role", () => {
    fc.assert(
      fc.property(distinctPathsArb(6), rolesSubsetArb, rolesSubsetArb, (paths, tRoles, rRoles) => {
        const template = configFrom(tRoles, paths.slice(0, 3));
        const repo = configFrom(rRoles, paths.slice(3, 6));

        for (const role of tRoles) {
          const templateRel = template[role] as string;
          if (rRoles.includes(role)) {
            expect(repoPathFor(templateRel, template, repo)).toBe(repo[role]);
          }
        }
      }),
    );
  });

  it("returns undefined for a template prompt whose role the repo never configured", () => {
    fc.assert(
      fc.property(distinctPathsArb(6), rolesSubsetArb, rolesSubsetArb, (paths, tRoles, rRoles) => {
        const template = configFrom(tRoles, paths.slice(0, 3));
        const repo = configFrom(rRoles, paths.slice(3, 6));

        for (const role of tRoles) {
          if (!rRoles.includes(role)) {
            expect(repoPathFor(template[role] as string, template, repo)).toBeUndefined();
          }
        }
      }),
    );
  });

  it("never answers with the template's own path for a prompt role, only the repo's", () => {
    fc.assert(
      fc.property(distinctPathsArb(6), rolesSubsetArb, rolesSubsetArb, (paths, tRoles, rRoles) => {
        const template = configFrom(tRoles, paths.slice(0, 3));
        const repo = configFrom(rRoles, paths.slice(3, 6));

        for (const role of tRoles) {
          const templateRel = template[role] as string;
          const result = repoPathFor(templateRel, template, repo);
          // The two pools are disjoint, so the template path is never a valid answer.
          expect(result).not.toBe(templateRel);
          expect(result === undefined || Object.values(repo).includes(result)).toBe(true);
        }
      }),
    );
  });

  it("returns undefined for every template prompt when the repo config is empty", () => {
    fc.assert(
      fc.property(distinctPathsArb(3), rolesSubsetArb, (paths, tRoles) => {
        const template = configFrom(tRoles, paths);
        for (const role of tRoles) {
          expect(repoPathFor(template[role] as string, template, {})).toBeUndefined();
        }
      }),
    );
  });

  it("is the identity for every path when the template config is empty", () => {
    fc.assert(
      fc.property(pathArb, distinctPathsArb(3), rolesSubsetArb, (rel, rPaths, rRoles) => {
        expect(repoPathFor(rel, {}, configFrom(rRoles, rPaths))).toBe(rel);
      }),
    );
  });

  it("is deterministic and mutates neither config", () => {
    fc.assert(
      fc.property(
        pathArb,
        distinctPathsArb(6),
        rolesSubsetArb,
        rolesSubsetArb,
        (rel, paths, tRoles, rRoles) => {
          const template = configFrom(tRoles, paths.slice(0, 3));
          const repo = configFrom(rRoles, paths.slice(3, 6));
          const templateBefore = { ...template };
          const repoBefore = { ...repo };

          const first = repoPathFor(rel, template, repo);
          const second = repoPathFor(rel, template, repo);

          expect(second).toBe(first);
          expect(template).toEqual(templateBefore);
          expect(repo).toEqual(repoBefore);
        },
      ),
    );
  });
});
