# Spec: a PR body a human can read (`prBody`, the `done` test plan)

Source of intent: TJ-1537. Written before the implementation.

## Problem

`prBody` dropped the agent's `summary` into the body verbatim and added nothing
but a footer. Agents write that summary as one unbroken paragraph, so the
reviewer got a wall of text.

Real example (`example-app#53`): a single 1,400-character paragraph covering what
had already shipped, the one remaining gap, what was implemented, the files
wired, the tests added, the docs touched, and a version bump. Every fact true,
none of it findable.

And nothing said how to test. The gate already ran lint, typecheck, and the unit
suite, so repeating those is not the answer: a reviewer wants the commands that
exercise the **new behavior**.

## Public surface

```ts
export function prBody(item: WorkItem, summary: string, testPlan?: string): string;

export interface PullRequestContent {
  commitType?: string;
  testPlan?: string;
}
```

and, on the agent outcome:

```ts
| { status: "done"; summary: string; type?: string; testPlan?: string }
```

## `prBody`

Composes a markdown body in a fixed order:

1. A `## What changed` heading, then the trimmed `summary`.
2. A `## How to test` heading, then the trimmed `testPlan` — **only when a
   non-blank test plan was given**. Absent, empty, and whitespace-only all omit
   the whole section, heading included. A heading over nothing is worse than no
   heading.
3. A `---` rule, then `Factory run for <item.id>.`, then `item.url` on its own
   line when the item has a non-empty one.
4. The hidden {@link GHOSTRAIL_MARKER}, last, always.

The rule matters: the footer is ghostrail's own text, and running it flush
against the agent's prose is what made the old body hard to scan.

**The exact layout is part of the contract**, because the rendered body is the
whole point of this change. One blank line separates every part, and there is
no trailing newline after the marker. For an item with a url and both sections
present, the body is exactly:

```
## What changed

<summary>

## How to test

<testPlan>

---

Factory run for <id>.
<url>

<!-- ghostrail -->
```

The url sits on the line directly under the factory-run line, with no blank
line between them: they are one footer block. Drop the url line for an item
without one, and drop the blank line plus the two `## How to test` lines plus
the plan when there is no test plan. Nothing else moves.

**The summary is never reformatted.** It is trimmed at the ends and otherwise
passed through byte for byte: markdown, bullets, code fences, and blank lines
all survive. `prBody` cannot turn a blob into good prose, and guessing at
paragraph breaks would corrupt code blocks. Structure comes from the headings
around it and, for the content itself, from the prompt.

**An empty summary still gets its heading.** `## What changed` is always
present, so the body has a predictable shape and an agent that reported nothing
is visibly odd rather than silently missing a section. This is deliberately
different from the test plan, which is optional by design.

**Determinism and purity.** Same inputs always give the same output; no I/O; the
`item` argument is never mutated. Never throws **for the declared types**: a
`WorkItem` and strings. It is an internal helper on a typed seam, not a public
API hardened against untyped callers, so a `null` item or a non-string summary
is out of contract and its behavior is deliberately unspecified.

## `parseAgentResult`: the `done` test plan

A `done` document keeps working exactly as before when it carries no
`testPlan`. When it carries one:

- a non-empty string `testPlan` is trimmed and carried on the outcome
- a `testPlan` that is absent, not a string, empty, or only whitespace is
  **omitted entirely** rather than carried as an empty string, so a consumer can
  test presence and get a truthful answer

This mirrors how `reason` behaves on `noop`. No other status gains a
`testPlan`, and adding one to a `blocked`/`failed`/`noop` document changes
nothing about how that document parses.

## Threading it through

`Publisher.openPullRequest` took `commitType` as a bare fourth positional.
Adding a fifth optional string beside it invites transposition at the call site,
so the two optionals become one {@link PullRequestContent} object. The publisher
reads `commitType` from it exactly as it read the positional argument, falling
back to its configured default, and passes `testPlan` to `prBody`.

Omitting the argument entirely must behave exactly as passing `{}`: the
configured commit type, and no test-plan section.

## What is not in scope

Existing repos keep the prompts `init` scaffolded (TJ-1534), so they will send
no `testPlan` until their prompt catches up. That is why the structural half
must stand on its own: a body with headings and a separated footer is an
improvement even when the content is still one paragraph.
