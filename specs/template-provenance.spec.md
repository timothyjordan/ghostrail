# Spec: template provenance (`src/init/template.ts`)

Source of intent: TJ-1497. Written before the implementation. Nothing in this
document is derived from reading implementation code; it defines the contract
the implementation must satisfy.

## Problem

`ghostrail init <template>` copies template files into a repo. Users then edit
those files (the product tells them to, via `/ghostrail customize`). When a later
ghostrail release improves a template, there is no way to tell what changed
upstream, or to distinguish a file the user edited from a file the template
changed. This module supplies that distinction.

## Vocabulary

For a single scaffolded file, three content hashes matter:

- **C** (current): the file as it exists in the user's repo right now. May be
  absent, if the user deleted it or the template later gained a new file.
- **T** (template): the file as it exists in the template shipped with the
  installed CLI. Always present, since the file list is derived from the
  template.
- **B** (baseline): the hash `init` recorded when it wrote that file. Absent when
  the repo predates this feature, when `init` skipped the file, or when the
  manifest is missing or unreadable.

## Public surface

```ts
export const MANIFEST_FILE = "ghostrail.template.json";

export interface TemplateManifest {
  template: string;               // template name, e.g. "code-local"
  version: string;                // ghostrail version that last wrote an entry
  files: Record<string, string>;  // repo-relative path -> sha256 hex
}

export type FileStatus =
  | "missing"
  | "up-to-date"
  | "unknown-baseline"
  | "upstream-changed"
  | "locally-modified"
  | "conflict";

export function hashContent(content: string): string;

export function classify(
  current: string | undefined,
  template: string,
  baseline: string | undefined,
): FileStatus;

export function mergeManifest(
  existing: TemplateManifest | undefined,
  template: string,
  version: string,
  written: Record<string, string>,
): TemplateManifest;

export function readManifest(repoPath: string): Promise<TemplateManifest | undefined>;
export function writeManifest(repoPath: string, manifest: TemplateManifest): Promise<void>;
```

## `hashContent`

Returns the sha256 of the UTF-8 bytes of `content`, lowercase hex, 64 characters.

Deterministic: equal input always yields equal output. Different input yields
different output (collisions are out of scope). The empty string is a valid
input and hashes to a normal 64-character digest.

`hashContent` does not normalize. Differing trailing newlines or line endings are
different content and must produce different hashes. Reporting a file as changed
when only its line endings changed is correct behavior for this module.

## `classify`

All three arguments are sha256 hex strings as produced by `hashContent`, except
that `current` and `baseline` may be `undefined`.

The function is **total** and its cases are **mutually exclusive**, evaluated in
this order:

| # | condition | result | meaning |
|---|---|---|---|
| 1 | `current` is `undefined` | `"missing"` | the template has a file the repo does not |
| 2 | `current === template` | `"up-to-date"` | nothing to do |
| 3 | `baseline` is `undefined` | `"unknown-baseline"` | differs, but we cannot tell who changed it |
| 4 | `baseline === current` | `"upstream-changed"` | untouched locally, template moved: safe to update |
| 5 | `baseline === template` | `"locally-modified"` | user edited it, template did not move |
| 6 | otherwise | `"conflict"` | both moved |

Case 1 takes precedence over all others, including when `baseline` is absent.
Case 2 takes precedence over case 3: a file matching the current template is
up to date even with no recorded baseline.

Every `(current, template, baseline)` triple must return exactly one of the six
values. The function never throws and never performs IO.

## `mergeManifest`

Produces the manifest to persist after an `init` run.

- `files` is `existing.files` with `written` layered on top. Entries in
  `existing.files` that are not in `written` are preserved unchanged. Entries in
  both take the value from `written`.
- `version` is set to the `version` argument, unconditionally.
- `template` is set to the `template` argument, unconditionally. Re-running
  `init` with a different template retargets the manifest.
- When `existing` is `undefined`, the result is `{ template, version, files: { ...written } }`.
- Pure: it must not mutate `existing` or `written`.
- An empty `written` is valid and yields a manifest with `existing`'s files, the
  new version, and the new template.

## `readManifest`

Reads `MANIFEST_FILE` from `repoPath`.

Returns `undefined`, rather than throwing, in every failure case:

- the file does not exist,
- the file is not readable,
- the content is not valid JSON,
- the parsed value is not an object, or is `null`, or is an array,
- `template` or `version` is missing or not a string,
- `files` is missing, is `null`, is not an object, or is an array.

A `files` object whose values are not all strings is rejected the same way
(`undefined`). This matters because a malformed manifest must degrade to
"baseline unknown", never to a wrong claim that a file is unmodified.

`files: null` is rejected exactly like a `null` top-level value. `typeof null`
is `"object"`, so a naive object check would let it through; it must not.

Extra unrecognized top-level keys are **stripped**. A successful read returns an
object carrying exactly `template`, `version`, and `files` and nothing else.
Passing through unvalidated data we do not understand would let a hand-edited
manifest smuggle fields into whatever writes it back.

## `writeManifest`

Writes `manifest` to `MANIFEST_FILE` in `repoPath` as JSON with a trailing
newline. Creates the file if absent, replaces it if present.

`readManifest(writeManifest(m))` round-trips: reading back a manifest that was
just written yields a value deep-equal to `m`.

## Integration contract for `ghostrail init`

- A normal `init` run writes or merges the manifest, recording a baseline **for
  the files that run actually wrote**. Files that were skipped because they
  already existed get no entry, because their true baseline is unknown and
  guessing it would produce a false "unmodified" verdict later.
- **Baseline adoption.** There is one case where a skipped file's baseline is not
  a guess: when its content is byte-identical to the template `init` would have
  written. Then it provably equals what `init` produces, so `init` records that
  baseline. This is what makes late adoption useful: in a repo scaffolded before
  this feature, every untouched file gets a correct baseline and only genuinely
  edited files remain unknown. An adoption must never overwrite a baseline
  already in the manifest; a recorded fact outranks an inference.
- Reporting must distinguish "no baselines are known" from "a manifest exists".
  A manifest with an empty `files` map tells us nothing, and `--diff` must not
  present it as provenance. The header and the late-adoption hint key off whether
  any baseline was found for the files being reported, not off manifest presence.
- `init --force` overwrites files, so every file it writes gets a fresh baseline.
- `init --diff` is **read-only**. It must not create, modify, or delete any file
  in the repo, including the manifest itself. Running it twice in a row leaves
  the repo byte-identical.
- `--diff` reports a status per template file and exits 0 whether or not
  differences exist. It is a report, not a check, so it does not fail the shell
  on drift.
- `--diff` prints statuses, not file contents. For any file whose status is not
  `up-to-date`, it also prints the absolute path of the shipped template file, so
  the user can run their own diff tool against it. Emitting a unified diff is
  explicitly not this command's job: the user's `diff`, `git diff --no-index`, or
  editor does it better, with color and a pager.
- `--diff` and `--force` together is a usage error: one is read-only and the
  other writes.
- The manifest file is never itself classified or diffed.
