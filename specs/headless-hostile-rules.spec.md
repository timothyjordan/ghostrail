# Spec: curating rules a headless run cannot follow (`classifyClaudeMdSections`)

Source of intent: TJ-1530. Written before the implementation.

## Problem

`ghostrail claude-setup` promises "a curated subset of your global rules" and
curated nothing. Against a real `~/.claude` it reported `6 sections (6 keep, 0
drop)`.

The signal list matched statuslines, keybindings, themes, and IDE names: the
terminal UI. It had no signal for the class of rule that actually breaks a
headless run, the ones addressed to a person who is not there. So the composed
factory CLAUDE.md carried rules telling the agent to ask the user first, ask for
explicit permission, and gate `gh pr create` on an approval message that cannot
exist in a `claude -p` run, plus rules telling it to create a branch, commit,
push, and open a PR, which directly contradict the scaffolded factory prompt's
"Do not use git: the factory owns commits, branches, and PRs".

An agent handed "wait for the user to confirm" has no user. Its most reasonable
move is to stop early and answer in prose, which reaches the factory as a bare
noop.

## Public surface

```ts
export type Verdict = "keep" | "drop";
export function classifyClaudeMdSections(sections: readonly Section[]): ClaudeMdSection[];
```

## `classifyClaudeMdSections`

Judges each section independently and returns one result per input section, in
the same order, preserving `heading` and `body` unchanged.

**Three families disqualify a section**, each matched case-insensitively as a
substring of the section's heading and body joined together:

1. **Interactive-only.** Terminal UI that does not exist headless: statuslines,
   keybindings, keyboard shortcuts, slash commands, themes, IDE and editor
   integrations.
2. **Waits on a human.** Anything instructing the agent to ask, confirm, seek
   permission or approval, prompt the user, or wait for a person. This is the
   family that turns a run into a stalled noop.
3. **Git the factory owns.** Anything instructing the agent to create a branch,
   commit, push, merge, or open a pull request. The factory does all of it, and
   an agent that tries produces a workspace the publish step cannot use.

**Verdict and reason.**

- A section matching no family gets `verdict: "keep"` and **no** `reason`
  property at all.
- A section matching any family gets `verdict: "drop"` and a non-empty `reason`
  naming both the phrase that matched and why that phrase disqualifies it, so
  the operator reading `claude-setup` output can judge the call. The three
  families give three distinguishable reasons.
- Families are tried in a fixed order, so a section matching more than one
  always reports the same family. The order is: interactive-only, then waits on
  a human, then git.

**Matching is case-insensitive** in both directions: an uppercase heading
matches a lowercase signal and the reverse.

**Granularity is the whole section, deliberately.** A section is kept or dropped
entire; there is no per-rule surgery. A wrong drop costs the operator a rule
they can move into the repo's own CLAUDE.md (which the factory profile carries
at run time) or into the factory prompt, and every drop is printed with its
reason. A wrong keep costs a stalled run that is hard to diagnose. The
asymmetry is the reason for the coarseness.

**Robustness and purity.** Never throws. An empty section list returns an empty
array. Empty headings and empty bodies are handled without error. Input sections
are never mutated. Same input always gives the same output; no I/O.
