# `skilltend` (vendored)

The future [`skilltend`](https://www.npmjs.com/package/skilltend) package: a
**white-label engine for installing and maintaining one agent skill across
coding agents.** It holds no skills of its own and names no product — the caller
supplies the skill's identity and content, so `ghostrail skill` and any other
consumer give users the same predictable flow under their own brand.

Vendored from [`timothyjordan/a14y`](https://github.com/timothyjordan/a14y)
@ `07ef2bbb8593` (`packages/apps/cli/src/skills/`), Apache-2.0 — the same licence
as ghostrail.

## Why vendored rather than depended on

Nothing on npm does this job. Three packages install agent skills
(`skill-installer`, `skillkit`, `agent-skill-manager`); **none of them implements
update, `--check`, or uninstall**, which is the whole point here — a skill you
ship is a skill you have to keep current. a14y's module does, so it is the
starting point.

It is vendored rather than extracted immediately because the API would otherwise
be shaped by exactly one real consumer. Extraction is planned once a second
usage has stabilised or a third consumer appears (TJ-1464).

**Keep changes here minimal and mechanical**, so extraction stays a directory
move.

## Deviations from upstream

Everything that differs from the a14y source, so the diff is auditable:

1. **Skill identity is injected, not hardcoded.** Upstream has module constants
   `SKILL_NAME = 'a14y'` / `SKILL_FILENAME`. Here there is a `SkillIdentity`
   (`{ name, filename }`) threaded through `skillFile`, `skillDir`, `planFile`,
   `buildTargets`, `agentTargets`, `explicitTarget`, and `scanInstalled`. This is
   the change that makes the engine white-label.
2. **Fixed a latent upstream bug.** `scanInstalled` compared
   `parseSkillName(content) === 'a14y'` against a string literal instead of the
   constant. It now compares against the injected identity, so ownership
   detection follows whoever is installing.
3. **Dropped `prompt.ts`.** It pulled in `chalk` and `prompts`; ghostrail has one
   runtime dependency and this engine should have none. Presentation is also the
   wrong thing to share: the library returns a *plan*, and each product renders
   and confirms it in its own voice.
4. **Strictness.** ghostrail enables `noUncheckedIndexedAccess`, so three regex
   captures in `frontmatter.ts` were narrowed (`match?.[1] ?? null` and friends).
   Semantics unchanged.
5. **Module resolution + formatting.** Relative imports carry `.js` for NodeNext,
   and files are Biome-formatted to ghostrail's style.

6. **Corrected four project-local skills directories.** For `cursor`, `copilot`,
   `gemini`, and `opencode`, upstream pointed a project-local install at the
   agent's own directory (`.cursor/skills` and friends). Those agents read the
   shared `.agents/skills` convention in a project; the per-agent directory is
   only the *global* location, which upstream already had right. Verified against
   [vercel-labs/skills](https://github.com/vercel-labs/skills), whose agent list
   is maintained by PRs from the agent authors. Worth porting back upstream.

## Agent directory data

The authority is [vercel-labs/skills](https://github.com/vercel-labs/skills)
(`src/agents.ts`), which carries 76 agents and takes PRs from agent authors. All
11 entries here were checked against it: every `globalSkillsDir` matched, and the
four `localDir` values above were corrected.

Two other npm sources disagree with it and with each other, so prefer vercel-labs:
`@skillkit/agents` maps `codex`, `cline`, and `antigravity` to per-agent project
directories where vercel-labs (and this registry) use `.agents/skills`.

7. **Widened the agent registry from 11 to 60**, ported from vercel-labs/skills.
   Entries are inert until detected, so breadth costs nothing for users who do not
   have a given agent installed.

## Not yet done

- 16 of vercel-labs' 76 agents are not ported: those with no `globalSkillsDir`
  or no detectable directory (`eve`, `promptscript`, `kimchi`, `minimax-code`,
  `zcode`, `universal`), and those whose path resolution needs logic beyond a
  simple join (`openclaw`, `astrbot`, `codebuddy`, `continue`, `jazz`,
  `kimi-code-cli`, `replit`, `devin`, `dexto`, `loaf`). Port them individually if
  someone needs them.
