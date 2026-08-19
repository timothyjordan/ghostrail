# Spec: the issue body reaches the agent (`renderPrompt`, Linear node parsing)

Source of intent: TJ-1529. Written before the implementation.

## Problem

The factory handed the agent a title and a URL it could not open. The Linear
queries selected `id identifier title url` only, `WorkItem` had no description
field, and `renderPrompt` substituted `{{id}}`, `{{title}}`, and `{{url}}` and
nothing else. The agent's tool list is Read, Edit, Write, Bash, Grep, Glob: no
WebFetch, no tracker MCP, so a link in the prompt is dead weight.

Observed against `timothyjordan/testbotpro`: TJ-683's description reads
"Milestone issue, will be broken into sub-issues when started", exactly the fact
that should have kept it out of the factory. The agent never saw it and spent 47
turns reconstructing scope from git history instead.

## Public surface

```ts
export const NO_DESCRIPTION = "(no description on the tracker item)";
export function renderPrompt(template: string, item: WorkItem): string;

export interface WorkItem {
  id: string;
  title: string;
  url?: string;
  description?: string;
}
```

## `renderPrompt`

Substitutes four placeholders, **every** occurrence of each, anywhere in the
template including inside code fences:

- `{{id}}` becomes `item.id`.
- `{{title}}` becomes `item.title`.
- `{{url}}` becomes `item.url`, or the empty string when `url` is absent.
- `{{description}}` becomes `item.description`, or `NO_DESCRIPTION` when
  `description` is absent, an empty string, or only whitespace. A present
  description is inserted trimmed at the ends.

**Blank counts as absent for `description`.** The node parsers already drop
blank descriptions, but `renderPrompt` is reachable from any source adapter, so
it makes the same judgement itself rather than trusting its caller. An empty
`### Description` section is exactly the misleading output the fallback exists
to prevent. Note this does **not** apply to `url`, which renders empty when
empty, or to `id` and `title`, which are inserted exactly as given.

"Whitespace" here means JavaScript's own notion, the one `String.prototype.trim`
uses, which includes the non-breaking space and the Unicode space separators as
well as spaces, tabs, and newlines. A tracker body pasted from a rendered page
can easily be nothing but non-breaking spaces, and that is no more a description
than an empty string is.

**Why the two absent-cases differ.** An absent `url` renders empty because the
surrounding template line reads `- Link: {{url}}` and an empty link is
self-evidently nothing. An absent `description` renders `NO_DESCRIPTION` instead
of empty because the template gives it its own `### Description` heading, and a
heading followed by nothing reads as "this issue says nothing", which is a
different and misleading claim.

**Unknown placeholders are left untouched.** `{{status}}`, `{{}}`, `{{ id }}`
(with spaces), `{{ID}}` (wrong case) all survive into the output verbatim. Only
the four exact lowercase names are substituted.

**"Every occurrence, anywhere" is meant literally, including inside longer runs
of braces.** `{{{id}}}` contains an exact `{{id}}` occurrence, so it renders as
`{` followed by the id followed by `}`. Nothing scans for a balanced outer
placeholder first. This is an edge case no real template has, and it is written
down only so the rule has one reading rather than two.

**No re-substitution.** Values are inserted, not re-scanned: a `title` that
itself contains the literal text `{{id}}` renders that text as-is and does not
become the id. This matters because tracker titles are arbitrary user text.

**Values are inserted raw.** No escaping, no trimming, no truncation. A
multi-line description keeps its newlines and its markdown.

**Determinism and purity.** Same inputs always give the same output; no I/O; the
`item` argument is never mutated. An empty template renders as an empty string.

## Parsing tracker nodes

`parseIssueNodes` (an `issues.nodes` payload) and `parseChildIssues` (an
`issue.children.nodes` payload) both map raw GraphQL nodes to internal nodes.

**Required fields.** `id`, `identifier`, and `title` must each be a string. A
node missing any of them, or holding a non-string in any of them, is skipped
entirely rather than partly kept. A payload that is missing, not an array, or
holds non-object entries yields the entries it can parse and skips the rest,
never throwing.

**`url` is optional.** A node without a string `url` is still kept, with `url`
absent from the result.

**`description` is optional, and blank counts as absent.** A string description
is carried with surrounding whitespace trimmed. A description that is missing, a
non-string, empty, or only whitespace is **omitted from the result entirely**
rather than carried as an empty string, so a consumer testing presence gets a
truthful answer and `renderPrompt` falls through to `NO_DESCRIPTION`.

**Interior content is preserved.** Trimming applies only at the ends: newlines,
markdown, and blank lines inside a description survive intact, because the whole
point is that the agent reads what the issue actually says.
