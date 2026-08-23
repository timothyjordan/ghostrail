# Spec: say pre-alpha out loud, everywhere someone might miss it

Source of intent: TJ-1595. Written before the code.

## Problem

The README already carries a "Status: pre-alpha" callout, and has since the
first commit. That is not enough: npm is public, and someone can land on
`ghostrail` from a search or an `npx` one-liner without ever opening the
README. The moment they actually run something — `ghostrail install`,
`ghostrail init`, or a board left open in a tab — is the moment the warning
has to be there instead.

This is not a stability gate. Nothing here refuses to run or asks for
confirmation. It is one sentence, said in the handful of places someone is
most likely to be looking, so nobody mistakes this for finished software.

## Behavior

**One string, defined once.** `STABILITY_NOTICE` in `src/version.ts`, next to
`VERSION`, is the single source of the wording. Every surface below prints or
renders this exact string rather than its own paraphrase, so the wording
cannot drift between the CLI and the boards.

- It is a single line: no embedded newline.
- It says the software is pre-alpha and names the actual risk: it is under
  active testing and can break, including breaking itself (the failure mode
  this project self-hosts on).

**`ghostrail install` prints it.** Before the global npm install starts,
`cmdInstall` writes `STABILITY_NOTICE` to stdout. This is the command the
README's quickstart leads with, so it is the first thing a brand-new user
sees run.

**`ghostrail init` prints it.** After a template is scaffolded (success path
only, not on a usage error or an unknown template), `cmdInit` writes
`STABILITY_NOTICE` to stdout alongside the existing "next:" guidance, so it is
part of what someone reads right after they have committed to trying this out
in a real repo.

**The board carries it.** `PAGE_HTML` (`src/board/page.ts`, the per-repo
`ghostrail board` page) renders `STABILITY_NOTICE` in a muted footer under the
runs table. A board can be left open indefinitely, so the notice has to be
part of the page someone is actually looking at, not just something they saw
once at install time.

**The cross-repo dashboard carries it too.** `DASHBOARD_PAGE_HTML`
(`src/dashboard/page.ts`, the `ghostrail dashboard` / `start`-managed page)
renders the same notice under its list, for the same reason.

## Unaffected

- The README's existing "Status: pre-alpha" line is untouched; it already
  says this and is not part of this change.
- `ghostrail run`, `watch`, `respond`, and `triage` do not print this on every
  tick. Those are the commands someone runs repeatedly once a factory is
  already set up, and repeating a warning on a loop that has already been
  accepted is the kind of noise that teaches people to stop reading warnings
  (the same reasoning `concurrencyAdvice` already applies to its own message).
- `cmdInit`'s error paths (unknown template, missing template argument,
  `--diff`, `--update`) are untouched: they exit before scaffolding anything,
  and the notice is tied to the success path.
- No behavior gates on this string: nothing refuses to run, exits non-zero, or
  prompts for confirmation because of it.
