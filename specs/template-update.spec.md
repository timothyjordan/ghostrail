# Spec: carrying a template change into a customized repo (`ghostrail init --update`)

Source of intent: TJ-1534. Written before the implementation.

## Problem

`ghostrail init` copies the templates once. The repo then edits them, because
`/ghostrail customize` tells it to. When a later release improves a template
there is no path that carries the improvement in: `--diff` reports drift and
stops, and `--force` overwrites the customization, which the skill correctly
forbids.

Three template improvements shipped in two days and none reached
`timothyjordan/testbotpro`. Each was ported by hand:

- `{{description}}`, without which the agent worked from a title alone
- `reason` on the noop result
- `testPlan` on the done result

Two separate defects made this worse than it had to be.

**The drift report cannot see a relocated prompt.** testbotpro keeps its prompts
at `ghostrail/prompts/` and points `[agent].prompt` there, but `--diff` walks
the *template's* file list. Every real prompt is invisible and the three it
names do not exist:

```
prompts/resolve-issue.md  missing (the template has it, this repo does not)
```

**A three-way merge is not available.** The manifest records a sha256 per file,
not the text. Merging needs the base *content*, so `git merge-file` is off the
table for every repo that exists today, and entirely for the many with no
manifest at all.

## What `--update` does instead

Two jobs, split by whether the answer is mechanical.

**Mechanical: take what the repo never touched.** A file whose current content
still hashes to its recorded baseline was never edited, so a changed template
can simply overwrite it, and the new baseline is recorded. This is safe by
construction and needs no judgement.

**Not mechanical: name what a customized file is missing.** For a file the repo
edited, `--update` writes nothing. It reports the *signals* the template gained
that the repo's copy lacks, which is the actual content of every hand port done
so far:

- **placeholders**: a `{{name}}` the template renders and this file never
  mentions
- **result fields**: a key in the result-document examples, like `testPlan` or
  `reason`, that the template documents and this file does not

Then it points at the skill, which knows how to place them in the repo's own
wording. Naming the two signals turns "diff 200 lines and infer intent" into
"your file is missing `{{description}}` and `testPlan`".

## Public surface

```ts
export function extractPlaceholders(text: string): string[];
export function extractResultFields(text: string): string[];
export function missingSignals(current: string, template: string): Signals;

export interface Signals {
  placeholders: string[];
  fields: string[];
}
```

## `extractPlaceholders`

Every distinct `{{name}}` in the text, where `name` is one or more ASCII
letters, digits, or underscores with no surrounding spaces. Returned sorted and
deduplicated, so the result is a set with a stable order.

The array is **fresh on every call** and owned by the caller. Nothing is cached
or shared between calls, so mutating a returned array cannot affect a later one.
The same holds for {@link extractResultFields} and for both arrays in
{@link Signals}.

`{{ name }}` with inner spaces does not count: the renderer does not substitute
it, so reporting it would send someone chasing a placeholder that never fires.
`{{}}` does not count. Nested runs like `{{{id}}}` contain `{{id}}` and count as
that. Case is preserved and significant: `{{ID}}` and `{{id}}` are two different
entries, and **both are extracted**. Extraction is purely syntactic, so a
template that writes `{{ID}}` yields `ID` here even though the renderer would
not substitute it. That would be a bug in the template, and hiding it helps
nobody.

Never throws. Deterministic. An empty text yields an empty array.

## `extractResultFields`

Every distinct JSON key named on a line that also mentions `"status"`. This
scopes the scan to the result-document examples the prompts document, so prose
elsewhere in the file cannot contribute a field.

A key is `"name":` with `name` one or more ASCII letters, digits, or
underscores. `status` itself is excluded: it is the discriminator, present in
every example, and never the thing a repo is missing.

**Everything here is literal and case-sensitive.** A line mentioning `"Status"`
does not mention `"status"` and is not scanned at all; a key literally named
`"Status"` is not the excluded discriminator and would be reported. The result
documents these prompts describe are real JSON with a lowercase `status`, so
matching the exact spelling is matching the thing itself.

**The scan is line-bounded.** A key and its colon must sit on the same line as
the `"status"` mention. A key split across a line break (`"reason"` on one line,
`: "why"` on the next) does not count. The examples in the prompts are written
one document per line, and a rule that reached across lines would start picking
up prose from whatever followed.

Returned sorted and deduplicated. Never throws. Deterministic. An empty text
yields an empty array.

## `missingSignals`

The placeholders and fields present in `template` and absent from `current`.
Set difference in that direction only: a repo that has **extra** placeholders or
fields the template lacks is not drifting behind, it is ahead or simply
different, and `--update` has nothing to say about it.

Both lists sorted and deduplicated. Both empty means a customized file has
nothing to take, which is the common and quiet case.

Never throws. Deterministic. Neither argument is mutated.

## Pairing a template file with the repo's copy

The template's own `ghostrail.toml` says which of its files fills each prompt
role (`[agent].prompt`, `[respond].prompt`, `[triage].prompt`). The repo's
`ghostrail.toml` says where that role's prompt lives in the repo. Pairing by
**role** rather than by path is what lets a relocated prompt be seen at all.

- A template file named as a prompt in the template's config is compared against
  whatever path the repo's config names for the same role.
- Any other file, `ghostrail.toml` included, is compared at the same relative
  path, as today.

Two different absences must not be confused, and they need opposite answers:

- **The repo's config could not be read or parsed** (`undefined` prompt paths).
  Nothing is known about where anything lives, so fall back to the template's
  own relative path: the current behavior, and the best guess available.
  Treating this as "no roles configured" would silently skip every prompt and
  report nothing at all, which is worse than guessing.
- **The config was read and simply does not name that role** (paths present,
  role absent). The repo has deliberately not enabled that stage, so the file is
  skipped rather than reported missing.

This is why the repo's paths are `PromptPaths | undefined` rather than a plain
object: an unreadable config and a config with no `[triage]` section are both
"no triage path", and only the type keeps them apart.

Three details, so the degenerate cases have one reading rather than two:

- **Roles are tried in a fixed order: agent, respond, triage.** A template file
  registered to more than one role resolves through the first of those it
  matches. That is a malformed template rather than a real case, but the answer
  must still be stable.
- **Paths are compared as exact strings, with no normalization.**
  `./prompts/resolve-issue.md` and `prompts/resolve-issue.md` are different
  paths here. Both configs are read the same way, so they agree in practice, and
  a normalizer would have to guess at platform separators to no benefit.
- **Degenerate strings are not special-cased.** An empty `templateRel`, or a
  config naming a role with an empty string, flows through the same comparison
  as any other value. There is no validation layer here; the config parser is
  where a nonsense path should be rejected.

## Reporting

The header names the template and the version compared against, because the
installed template is the last *published* release. A user diffing against it
can be current with the release and still behind `main`, and should be told
which one they just checked.

Every file gets a line. Files that are up to date say so. Files written say what
was taken. Files with signals list them, one per line, labelled by kind.

The closing summary names the number of signals still needing a human and the
skill command that places them. When nothing needs placing, it says that
plainly instead.

## Safety

`--update` never writes a file the repo edited. The only writes are files whose
content still matches their recorded baseline, plus the manifest. It is
read-only for any repo with no manifest, since without a baseline nothing can be
shown to be untouched.

**A file the repo does not have is reported, not written.** Scaffolding an
absent file is what a plain `init` is for, and doing it here would both write
files nobody asked `--update` to carry and break the claim above, since a file
that does not exist has no baseline to be judged against.

Running it twice is the same as running it once. It cannot be combined with
`--force` or `--diff`; those are refused with a usage error rather than silently
ordered.
