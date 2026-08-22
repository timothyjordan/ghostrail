# Spec: sectioned `self-update` output (TJ-1516)

Source of intent: TJ-1516. Written from the bug report and the current
behavior, not from the implementation.

## Problem

`ghostrail self-update` upgrades the CLI itself, then delegates to
`ghostrail skill` to refresh the installed skill for every coding agent on the
machine. The skill step's stdout is forwarded verbatim, immediately after the
CLI's own status line, with nothing marking where one action ends and the
other begins:

```
updating ghostrail (currently 0.7.2)...

updated 0.7.2 -> 0.7.3

  current   Claude Code — /home/timothy/.claude/skills/ghostrail/SKILL.md
  current   GitHub Copilot — /home/timothy/.copilot/skills/ghostrail/SKILL.md
  current   Gemini CLI — /home/timothy/.gemini/skills/ghostrail/SKILL.md
  current   Codex — /home/timothy/.codex/skills/ghostrail/SKILL.md
  current   Antigravity — /home/timothy/.gemini/antigravity/skills/ghostrail/SKILL.md
  current   OpenCode — /home/timothy/.config/opencode/skills/ghostrail/SKILL.md

already up to date
```

The CLI update already succeeded (`0.7.2 -> 0.7.3`) by the time "already up to
date" prints, so a reader cannot tell at a glance whether that line means the
CLI update did nothing, or the skill refresh did. It is in fact the skill
refresh: every listed skill file already matched what the new CLI version
ships, so there was nothing to write. Nothing in the output says that.

## Behavior

`cmdSelfUpdate` groups its output into two clearly labeled sections, in the
order the two actions happen: `ghostrail:` (the CLI binary itself) and
`skills:` (the per-agent skill refresh delegated to `ghostrail skill`).

- The `ghostrail:` section carries every message about the CLI binary's
  version: the already-latest shortcut, the version transition on a real
  update, and every failure branch that speaks about npm, the resolved
  install, or a split install. Nothing about the skill step appears in this
  section.
- The `skills:` section carries the skill step's forwarded stdout, and only
  appears when the skill step actually runs (see the existing "skill step
  runs only on a real update or already-latest" rule in
  `self-update-verify.spec.md`, unchanged here). When the CLI update itself
  fails, there is no `skills:` section at all, since the skill step never
  runs.
- Each section header is on its own line, so a reader can visually separate
  "what happened to the CLI" from "what happened to the skills" without
  parsing prose.
- This is a presentation change only. Every exit code, every existing
  substantive message (which version, which paths, which error), and every
  condition under which the skill step runs or is skipped is exactly as
  specified in `self-update-verify.spec.md`. This spec adds structure around
  that content; it does not change when any message appears or what it says.

## Unaffected

- `ghostrail skill` run directly (not via `self-update`) is unchanged: its own
  "already up to date" line is unambiguous in that context, since there is no
  preceding CLI-update line to confuse it with.
- The exit codes, ordering of `latestVersion`/`npmInstall`/`installedVersion`
  calls, and every failure-branch wording rule in `self-update-verify.spec.md`
  are unchanged.
- The `skills:` section's contents are still whatever `ghostrail skill`
  prints; this spec only adds a header around them, not new formatting inside
  them.
