# Spec: secrets setup (`src/secrets/setup.ts`, `src/secrets/editor.ts`)

Source of intent: TJ-1504. Written before the implementation. Nothing in this
document is derived from reading implementation code; it defines the contract
the implementation must satisfy.

## Problem

Ghostrail reads credentials from `~/.config/ghostrail/secrets.env` (the global
secrets file) and from a repo-local `.ghostrail.env`, with precedence repo >
global > ambient environment. Today a user has to know that file exists, know
its exact path, know which variable names ghostrail actually reads, and hand
create it. The cutover runbook still tells people to `export` the values
instead, which is the thing the secrets loader was built to avoid.

`ghostrail secrets-setup` closes that gap: it creates the global file with a
commented placeholder for every credential ghostrail knows about, and when the
file already exists it tops it up with placeholders for any credential the file
does not yet mention. Then it opens the file in the user's editor so the values
can be filled in without ever passing through a terminal, a shell history, or an
agent transcript.

## Vocabulary

- **Known secret**: a variable name ghostrail itself reads or forwards across
  all supported agent connectors, GitHub, and Linear. The list is exactly
  `DEFAULT_FORWARD_ENV` from `src/secrets/known.ts` (re-exported from
  `src/factory/build.ts`); container runs narrow forwarding to shared GitHub
  credentials plus the active connector's `authEnvVars` (see
  `specs/agent-secrets-and-antigravity-auth.spec.md`). `KNOWN_SECRETS` and
  `DEFAULT_FORWARD_ENV` must never drift.
- **Mentioned**: a key the file already refers to, whether as a live assignment
  (`GH_TOKEN=ghp_x`) or as a commented placeholder (`# GH_TOKEN=`). Both count.
  This is what makes the command idempotent.
- **Missing**: a known secret the file does not mention.

## Public surface

```ts
export interface SecretSpec {
  key: string;          // the variable name
  description: string;  // one line, what it is and where to get it
}

export const SECRETS_FILE_MODE = 0o600;
export const SECRETS_DIR_MODE = 0o700;

export const KNOWN_SECRETS: readonly SecretSpec[];

export function mentionedKeys(content: string): Set<string>;
export function missingSecrets(content: string | undefined): SecretSpec[];
export function renderFile(specs: readonly SecretSpec[]): string;
export function appendPlaceholders(existing: string, specs: readonly SecretSpec[]): string;

export function resolveEditor(env: Record<string, string | undefined>): string[] | undefined;
```

## `KNOWN_SECRETS`

- Contains one entry per name in `DEFAULT_FORWARD_ENV`, in that same order, and
  no others. A name added to `DEFAULT_FORWARD_ENV` without a description here
  must fail the **build**, not scaffold a file that silently omits the key. The
  descriptions are therefore keyed by a type derived from the forwarding list,
  so an undescribed name is a type error. The ordered-parity test is defense in
  depth: it holds today because both are derived from one array, and it is what
  catches a later change that re-authors either list independently.
- Every `description` is non-empty and single-line (contains no `\n`).
- Every `key` is a plausible environment variable name: `/^[A-Z][A-Z0-9_]*$/`.

## `mentionedKeys`

Returns the set of variable names the content refers to, live or commented.

- A live assignment counts: `GH_TOKEN=x` yields `GH_TOKEN`.
- A commented placeholder counts: `# GH_TOKEN=`, `#GH_TOKEN=`, and
  `#   export GH_TOKEN=` all yield `GH_TOKEN`.
- A live `export GH_TOKEN=x` counts, matching the loader's own parsing.
- Leading and trailing whitespace around the line and around the key is ignored.
- A key with no `=` on the line does not count: a prose comment that happens to
  name a variable (`# set GH_TOKEN before running`) is not a mention. Requiring
  the `=` is what separates a placeholder from prose.
- A line whose key is empty does not count.
- The value, if any, is irrelevant and is never inspected or returned. This
  function must not return, log, or otherwise surface any value.
- Returns an empty set for empty content.

## `missingSecrets`

- `missingSecrets(undefined)` (the file does not exist) returns all of
  `KNOWN_SECRETS`, in `KNOWN_SECRETS` order.
- Otherwise returns the entries of `KNOWN_SECRETS` whose key is not in
  `mentionedKeys(content)`, preserving `KNOWN_SECRETS` order.
- Returns an empty array when the content mentions every known secret.
- Unknown keys in the file (things ghostrail does not read) are ignored: they
  never appear in the result and are never a reason to report a problem.

## `renderFile`

Produces the full content of a fresh secrets file.

- Begins with a header comment explaining what the file is, that ghostrail reads
  it, and that values in it override the ambient environment.
- Then one block per spec, in the given order: the description as a comment,
  followed by a commented placeholder line `# KEY=`.
- A description containing newlines is emitted as one comment line per line, so
  a multi-line description cannot produce an uncommented line. `KNOWN_SECRETS`
  descriptions are single-line, but the function is exported and must hold the
  all-comments property for any input it is given.
- Every non-blank line is either a comment or a commented placeholder. A freshly
  rendered file therefore parses to zero live variables: creating it must never
  change what ghostrail resolves. This is the load-bearing property, since the
  file sits above the ambient environment in the precedence order, so any
  accidentally-live empty line would blank out a working exported credential.
- Ends with exactly one trailing newline.
- `renderFile([])` still returns the header, and still ends with one newline.

## `appendPlaceholders`

Adds placeholder blocks for `specs` to the end of `existing` content.

- **Append-only.** When `existing` has any non-whitespace content, every byte of
  it up to its trailing newlines is preserved, in order, at the start of the
  result: the result starts with `existing` stripped of trailing newlines. No
  existing line is reordered, rewritten, uncommented, or removed. Existing
  values survive untouched. Only the run of trailing newlines may change, which
  is what stops repeated runs from accumulating blank lines.
- Separates the old content from the new block by exactly one blank line.
- `existing` that is empty or **only whitespace** is treated as having no
  content: it is dropped rather than preserved, and the result is just the
  appended block, with no separator and no leading blank line. Preserving a
  spaces-only first line and gluing the block onto it would serve nobody, so the
  prefix guarantee above deliberately does not apply to this case.
- Ends with exactly one trailing newline, as `renderFile` does.
- Appends exactly the specs it is handed, without consulting `existing`. It does
  not deduplicate; deciding what is actually missing is `missingSecrets`'s job,
  and the command always passes it that result.
- The appended block carries a short comment noting it was added by
  `secrets-setup`, then the same description + `# KEY=` blocks `renderFile`
  uses.
- `appendPlaceholders(existing, [])` returns `existing` unchanged.
- The appended lines are all comments, so the same "adds no live variable"
  property as `renderFile` holds.
- Idempotent in composition: appending the result of `missingSecrets` and then
  recomputing `missingSecrets` on the new content yields an empty array. Running
  the command twice in a row must add nothing the second time.

## `resolveEditor`

Picks the editor command to launch, as an argv array.

- Prefers `VISUAL`, then `EDITOR`.
- Splits the chosen value on whitespace so `code -w` or `emacsclient -nw` works,
  and drops empty segments.
- A variable that is unset, empty, or only whitespace does not count as chosen:
  `VISUAL=""` with `EDITOR=vim` resolves to `["vim"]`, not to `undefined`.
- Returns `undefined` only when neither variable yields a non-empty segment. The
  caller must then tell the user the path and skip launching rather than
  guessing at an editor.

## Command behavior (`ghostrail secrets-setup`)

Resolves the global directory the same way the rest of the CLI does:
`$GHOSTRAIL_HOME`, else `$XDG_CONFIG_HOME/ghostrail`, else
`<home>/.config/ghostrail`, and operates on `secrets.env` inside it.

**Preview (no flags).** Reports the resolved path, whether the file exists, and
the keys that would be added. Writes nothing, creates no directory, and launches
no editor. Exit code 0.

**`--write`.** Creates the file (with the directory, mode `0o700`) when absent,
or appends the missing placeholders when present. The file is written mode
`0o600`. When nothing is missing, the file is left completely untouched and the
command says so. Exit code 0.

**Editor.** After a successful `--write`, opens the file with `resolveEditor`,
inheriting the terminal so a full-screen editor works. Skipped, with the path
printed instead, when `--no-edit` is passed, when no editor resolves, or when
stdin is not a TTY (so a headless or cron invocation can never hang waiting on
an editor). A non-zero exit from the editor is reported but does not fail the
command: the file is already written, and the user's editor exiting oddly is not
ghostrail's error. Exit code stays 0.

**Never prints a value.** The command reads an existing secrets file to decide
what is missing. Its output names keys only. No code path prints, logs, or
includes a value from the file, including on any error path.
