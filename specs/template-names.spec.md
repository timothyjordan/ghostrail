# Spec: quickstart template names (`src/cli/commands.ts`, `templates/`)

Source of intent: TJ-1543. Written before the implementation. Nothing in this
document is derived from reading implementation code; it defines the contract
the implementation must satisfy.

## Problem

Ghostrail ships two quickstart templates for `ghostrail init`, named
`code-local` and `content-loop`. Neither qualifier carries its weight: every
template runs locally until `[backend]` says otherwise, and "loop" describes
ghostrail's own operating model, not something specific to the content
template. The names should say what each template is for, nothing else.

## Behavior

- The quickstart templates are named `code` and `content`.
- `ghostrail init code` scaffolds the code-factory template (CI gate, real
  PRs) that `ghostrail init code-local` used to scaffold.
- `ghostrail init content` scaffolds the content-factory template (no gate,
  draft PRs) that `ghostrail init content-loop` used to scaffold.
- The templates live under `templates/code/` and `templates/content/` in the
  package, replacing `templates/code-local/` and `templates/content-loop/`.
- `ghostrail init <template> --diff` and the `ghostrail.template.json`
  provenance manifest it reads record the template under its new name
  (`"code"` / `"content"`), since the manifest's `template` field is exactly
  the string passed to `init`.
- The `code` template's `[factory] name` is `"code"`, matching the template
  name the way the `content` template's `[factory] name` already matches
  `"content"`.
- `ghostrail init` (with no template, or an unrecognized one) lists the valid
  template names in its usage message, reflecting the new names.

## Unaffected

- Everything else about what each template scaffolds: the config shape, the
  prompt files, the gate/no-gate distinction, and the `--force`/`--diff`
  semantics of `ghostrail init` are unchanged.
- The provenance model in `specs/template-provenance.spec.md` (hashing,
  classification, manifest merge) does not change; only the template-name
  strings that flow through it do.
- A repo already scaffolded from `code-local` or `content-loop` keeps working:
  its existing `ghostrail.template.json` still records the old name it was
  actually scaffolded from, and `classify`/`--diff` do not depend on that name
  matching a currently valid template.
