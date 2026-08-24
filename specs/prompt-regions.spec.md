# Spec: managed and editable regions in prompts (TJ-1539)

Source of intent: TJ-1539, and the decision recorded on it. Written before the
implementation.

## Problem

TJ-1534 shipped `init --update`. It splits its work by whether the answer is
mechanical: a file still hashing to its recorded baseline is overwritten, and a
file the repo edited is never written, only *reported*. The report names the
placeholders and result fields the template gained, and a human places them.

That report exists because ghostrail cannot tell which parts of a prompt are its
own contract and which parts the repo wrote. A prompt is one opaque blob with
one hash, so a single reworded sentence anywhere in the file forfeits every
update to the file forever.

The fix is to stop treating the file as a blob. Mark the regions ghostrail owns,
hash those regions independently, and rewrite them in place. No baseline
*content* is needed: ghostrail owns the region outright, so the current text is
irrelevant to producing the new text. This is the three-way merge TJ-1534 asked
for, reached from a direction that does not need the base.

## The evidence this is shaped correctly

Four prompt changes have shipped. Where each would land under this scheme:

| Change | What it touched | Region |
| --- | --- | --- |
| TJ-1529 `{{description}}` | added `### Description` and `{{description}}` | `item` |
| TJ-1533 `reason` | rewrote the `noop` JSON shape line | `result-contract` |
| TJ-1537 `testPlan` | rewrote the `done` JSON line, added the writing guidance | `result-contract`, plus editable prose |
| TJ-1583 `## Prior discussion` | added an entirely new section | `prior-discussion`, **not present in any existing repo** |

TJ-1583 is the case a naive scheme gets wrong. It adds a section that no
existing repo has, so there is no region to rewrite. It has to be *inserted*,
which is why placement is part of this spec rather than a follow-up.

## Marker syntax

```markdown
<!-- ghostrail:managed id="result-contract" -->
...text ghostrail owns...
<!-- /ghostrail:managed -->
```

An HTML comment, because the agent reads this file as its prompt and a marker
must not read as an instruction to it. The shape matches `GHOSTRAIL_MARKER`
(`<!-- ghostrail -->`) already used on PR and comment bodies.

- `id` is required and identifies the region across versions. It is how a
  region in the repo's copy is matched to a region in the template, so it must
  be stable: renaming an id in a template makes every repo look like it is
  missing the new one and carrying an unknown old one.
- Ids match `[a-z0-9][a-z0-9-]*` and are unique within a file.
- Everything outside a marker pair is editable and is never written.
- Regions do not nest. A `managed` start before the previous one closes is a
  parse error.
- An unclosed region, a close with no open, a duplicate id, or a malformed id
  is a parse error for the whole file.

A parse error never blocks the update: the file falls back to TJ-1534's signal
behavior, exactly as an unmarked file does, and the error is reported. Refusing
to write is always available and always safe.

## The split

Managed is text whose correctness is a property of the CLI. Editable is
everything the repo is meant to make its own. Applied to the shipped templates:

| Region id | Content | Why managed |
| --- | --- | --- |
| `item` | the issue/brief/feedback block carrying `{{id}}`, `{{title}}`, `{{url}}`, `{{description}}` | the renderer substitutes exactly these names |
| `prior-discussion` | the `.ghostrail/comments.md` section | the factory writes that file |
| `result-contract` | the `result.json` shapes, and the sentence defining `type` | the parser reads these keys; `type` sets `commitType` |

Left editable: the role framing, "match the surrounding code", `## What to do`,
and the guidance on how to *write* `summary` and `testPlan`.

That last one is a deliberate line. The `summary`/`testPlan` prose is voice, not
contract, and it is the text a repo is most likely to reword for its own
conventions. Because regions hash independently, a repo that rewords it still
receives every `result-contract` update. Putting it inside `result-contract`
would mean one tweaked adjective forfeits the JSON shape updates, which are the
highest-frequency change of the four above.

`triage.md` keeps one known gap: its `result.json` shapes live inside the
numbered steps of `## What to do`, which is editable, so only its
`triage-schema` section is managed. Marking a fragment inside a numbered list
would break the list, and restructuring the prompt is a larger change than
marking one up. The `done`/`blocked` shapes it uses there have not changed since
the prompt was written.

One consequence for the templates themselves: the `summary` bullet currently
mixes a publisher constraint ("do not add headings; the factory supplies its
own", which is coupled to `github-publisher`) with style advice. The constraint
moves up into the managed contract text so each region is cleanly one thing.

## Per-region behavior on `--update`

A region's hash covers its **body**, the text between the markers, not the
markers themselves. So re-indenting a marker line does not read as an edit.

For each managed region in the template, matched to the repo's copy by id:

| Repo's copy | Recorded hash | Action |
| --- | --- | --- |
| region absent | any | insert it, if it can be placed; else report unplaceable |
| body equals the template's | any | already current: record the hash, report nothing |
| body equals the recorded hash | body differs from template | rewrite with the template's body, record it, report `updated` |
| body differs from both, or nothing recorded | | leave it, report `edited locally`, **do not record** |

The last row is the load-bearing rule. Never silently discard an edit, even in
a region the repo was told not to touch. Not recording the hash is what keeps
the report honest on the next run: recording it would make a local edit look
like the baseline, and the run after would overwrite it silently.

The third row's "record it" is what lets a human resolve a conflict. Once they
port the change and the body matches the template, the second row takes over and
the region goes quiet.

A region with nothing recorded is treated as conflicted rather than as
up-to-date. A repo adopted with `--update` and no manifest has no proof any
region is untouched, and guessing in the direction of writing is the one
mistake this design must not make.

When a file has **no** recorded region baselines at all, that extends to
insertion: nothing is written, not even a region the file lacks. An insert is
still a write, and without a baseline there is no way to tell a section the repo
never received from one it deliberately removed. Regions that already match the
template are still hashed, so adopting a baseline once (a bare `init`, or this
same run recording what it could prove) makes the next run able to merge. The
report says so once per file rather than once per region.

## Placement of a new region

A region the template has and the repo lacks is inserted, so a section added
upstream (TJ-1583) reaches repos that already customized the file.

Placement is anchored on the regions the repo *does* have, using the template's
region order:

1. Walk the template's regions that precede the missing one, nearest first.
   The first one that also exists in the repo's copy is the anchor: insert
   immediately after its closing marker.
2. If none precede it in the repo's copy, walk the ones that follow, nearest
   first, and insert immediately before the first match's opening marker.
3. If the repo's copy has managed regions but none the template also has, there
   is no anchor. Report it as unplaceable and write nothing.

A file with **no** managed regions at all is not that case. It is the migration
case: a prompt scaffolded before regions existed. Nothing is reported for it and
nothing is written, and it falls through to the signal report exactly as it does
today. Reporting every template region as unplaceable would put a few lines of
noise on every prompt of every repo that exists, which is the opposite of what
this is for.

Inserted text is the template's full block, markers included, separated from its
neighbours by one blank line.

Anchoring on regions rather than on line numbers or headings is what makes this
survive the editable text having been rewritten, which is the entire point.

## Manifest

`ghostrail.template.json` gains one optional key:

```jsonc
{
  "template": "code",
  "version": "0.15.2",
  "files": { "prompts/resolve-issue.md": "<sha256 of the whole file>" },
  "regions": {
    "prompts/resolve-issue.md": { "item": "<sha256>", "result-contract": "<sha256>" }
  }
}
```

`regions` is keyed by the same manifest key as `files`, then by region id.
Absent means "no regions recorded", which is what every repo written before this
change looks like, and is handled by the table above without special-casing.

The whole-file hash in `files` keeps its current meaning and keeps working: a
file untouched end to end is still taken wholesale, without consulting regions
at all. Region merging is what happens on the branch that previously only ever
reported.

## Reporting

Region outcomes are reported per file, under the file's existing line:

```
  prompts/resolve-issue.md
    customized, merged 2 managed region(s):
      updated       result-contract
      inserted      prior-discussion
      edited locally  item  (left alone; port it by hand)
```

A file where every managed region is current and nothing else is missing says
`up to date`. Counts roll up into the existing summary, which gains a merged
count alongside the took and pending counts. A conflicted or unplaceable region
counts as pending, because it still needs a human, and continues to point at
`/ghostrail update`.

## Migration

Repos scaffolded before this change have no markers, so `parseRegions` finds no
regions, `mergeRegions` reports nothing and writes nothing, and every file falls
through to the signal report unchanged. Nothing breaks, nothing silently changes
behavior, and no new output appears on a repo that has not adopted regions.

Adopting regions means taking the template's copy of a file, which is what plain
`init` and `--force` already do, or a guided pass by the skill. The skill's
`update` section says so, and `customize` learns that markers are structural: it
may rewrite anything outside them, and must not move, rename, or delete a marker
or edit text inside one. Without that, the next `customize` pass strips the
markers and undoes this.

## Public surface

```ts
// src/init/regions.ts
export interface ManagedRegion {
  id: string;
  /** Text between the markers, exclusive. */
  body: string;
  /** Offsets of the whole block, markers included. */
  start: number;
  end: number;
}

export type RegionParse =
  | { ok: true; regions: ManagedRegion[] }
  | { ok: false; error: string };

export function parseRegions(text: string): RegionParse;

/** sha256 per region body, keyed by id. */
export function regionHashes(regions: ManagedRegion[]): Record<string, string>;

export interface RegionMerge {
  /** The file's new text. Equal to the input when nothing was written. */
  text: string;
  updated: string[];
  inserted: string[];
  conflicted: string[];
  unplaceable: string[];
  /** Hashes to record: written regions and already-current ones only. */
  hashes: Record<string, string>;
}

export function mergeRegions(
  current: string,
  template: string,
  recorded: Record<string, string> | undefined,
): RegionMerge | { error: string };
```

Every function is pure and takes text, so the merge is testable without a
filesystem, a git repo, or a scaffolded template.
