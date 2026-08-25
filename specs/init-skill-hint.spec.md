# Spec: `ghostrail init` skips the skill-install hint when the skill is already installed

Source of intent: TJ-1471. Written before the implementation.

## Problem

`ghostrail init <template>` always ends with:

```
next: `ghostrail skill` installs the /ghostrail skill for your coding agent,
      then run `/ghostrail customize` there to tailor the prompts to this repo
```

This prints unconditionally, even when the user already installed the
`/ghostrail` skill globally (the default scope `ghostrail skill` writes to).
Telling someone to do something they already did wastes their attention and
reads as if `init` does not know its own state.

## Behavior

- After scaffolding template files (the plain, non-`--diff`, non-`--update`
  path of `ghostrail init`), the command checks whether the ghostrail skill is
  already installed and current, using the same detection
  `ghostrail skill --check` uses (global scope, no explicit agents, default
  install method): the same targets `ghostrail skill` would plan for on this
  machine.
- **If every detected target is already up to date**, the closing hint drops
  the install step and only tells the user to customize:

  ```
  next: run `/ghostrail customize` in your coding agent to tailor the prompts to this repo
  ```

- **Otherwise** (the skill is not installed anywhere detected, is out of
  date, or detection itself fails) `init` prints the original two-line hint
  unchanged, install step included:

  ```
  next: `ghostrail skill` installs the /ghostrail skill for your coding agent,
        then run `/ghostrail customize` there to tailor the prompts to this repo
  ```

- Detection failures (for example an unreadable agent config) must not fail
  `init` itself. The command already succeeded at scaffolding; a hint is best
  effort, so any error from the skill-detection step falls back to the
  original two-line hint rather than surfacing an error or crashing.

## Unaffected

- `ghostrail init --diff` and `ghostrail init --update` do not print this
  hint today and continue not to.
- The `--force` and `--repo` flags of `init` are unrelated to this check and
  keep their existing behavior.
- `ghostrail skill` itself (its own detection, `--check`, install, and
  uninstall behavior) is unchanged; `init` only reads its plan, it never
  installs or writes the skill on the user's behalf.
- The rest of `init`'s output (`initialized ... wrote N file(s)`, the
  `kept ... existing` note, and repo registration) is unchanged.
