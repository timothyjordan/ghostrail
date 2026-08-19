# Spec: a noop always carries a reason when the agent said anything

Source of intent: TJ-1533. Written before the implementation.

## Problem

TJ-1528 gave the noop outcome a `reason`, but only filled it on the path where
the agent writes **no** result document. That is the rare path. The common one
is an agent doing exactly what the prompt asks: writing `{"status":"noop"}`,
which parses to a reason-less noop.

Verified against `timothyjordan/testbotpro` with a local build: a 113 second run
in which the agent wrote its result document still produced the tracker comment
"The agent gave no reason, so this one needs a human look".

Two causes, and the second matters more:

1. The scaffolded prompts document the noop result as `{"status":"noop"}` and
   never mention `reason`, so an agent has no reason to supply one.
2. The recovery only ran when the document was missing. The
   `claude -p --output-format json` envelope carries the agent's closing
   statement on **every** clean exit, including one where the agent also wrote a
   result document, and that text was discarded in exactly the case that
   happens.

Fixing only the prompt would leave every already-scaffolded repo broken:
`ghostrail init` copies the templates once and the consuming repo keeps its own
copy forever. So the recovery has to work without any prompt change.

## Public surface

```ts
export function spokenReason(stdout: string): string | undefined;
```

## `spokenReason`

The agent's own closing statement, or `undefined` when it said nothing.

- The value is the envelope's `result` field, found exactly as
  {@link resultFromJson} finds it: the whole text parsed as one JSON object
  first, then the last non-empty line. The two attempts are a **chain**, not a
  branch on parseability: the second runs whenever the first does not yield a
  usable `result`, whether that is because the text did not parse or because it
  parsed into an object with no usable `result`. The first attempt that yields
  one wins.
- A found value is bounded the same way every recorded reason is bounded:
  longer than 500 characters is truncated to 500 with a trailing `…`. This
  string reaches a tracker comment and a run row. "Characters" here means
  JavaScript's own count, UTF-16 code units, and the cut is a plain slice at
  500 of them. A surrogate pair straddling the boundary may be split. This is a
  guarantee about size, not about rendering: the point is that an unbounded
  agent monologue cannot flood a tracker comment.
- `undefined` when there is no envelope, no `result` field, or a `result` that
  is not a non-empty string. It never returns an empty or whitespace-only
  string: a blank reason is indistinguishable from no reason, and the caller
  needs to tell those apart to decide whether to fall back.
- Never throws, for any input. Deterministic; no I/O.

Note what it is **not**. Unlike `describeSilentRun`, it never consults stderr,
never falls back to raw stdout, and never invents text. Its only job is "did the
agent say something, and what". The caller decides what a `undefined` means.

## Which reason wins

The agent adapter resolves a noop's reason in this order:

1. **The agent's result document.** If it wrote `{"status":"noop","reason":"…"}`
   with a usable reason, that reason is the reason. The agent is the best
   available narrator of its own decision, and a prompt that asks for a reason
   gets a better one than any recovery can reconstruct.
2. **The envelope.** If the document was a noop with no usable reason, and the
   envelope holds a closing statement, that statement becomes the reason. This
   is the path that makes the feature work on a prompt written before `reason`
   existed.
3. **Nothing.** If neither is available the noop carries no reason, and the
   caller says so plainly rather than inventing one.

This ordering applies whether the reason is missing because the key was absent,
empty, whitespace-only, or the wrong type: `parseAgentResult` already collapses
all of those to "no reason", and all of them fall through to the envelope.

**Only noop is affected.** A `done`, `blocked`, or `failed` document is returned
exactly as parsed, with no envelope consultation, even when the envelope holds
text and even when the document's own field is empty. Those statuses have their
own required fields and their own failure handling.

**The missing-document path is unchanged.** No result document plus exit code 0
still yields a noop whose reason comes from `describeSilentRun`, which does
consult stderr and raw stdout and always produces something. A non-zero exit
still routes to `failed` via `describeAgentFailure`.
