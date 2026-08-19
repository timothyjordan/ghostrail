# Spec: why a noop happened (`describeSilentRun`, `parseAgentResult` noop reason)

Source of intent: TJ-1528. Written before the implementation.

## Problem

The agent adapter reported `{status:"noop"}` in two situations that mean
completely different things:

- the agent looked at the work, decided there was nothing to do, and wrote
  `{"status":"noop"}` into its result document
- the agent exited 0 and wrote no result document at all

Both printed `TJ-683: no change` and nothing else. Observed against
`timothyjordan/testbotpro`: the real run wrote no result (90s); a replay of the
identical invocation wrote `{"status":"noop"}` (168s, 47 turns, $1.05). Nothing
downstream could tell them apart.

Meanwhile `claude -p --output-format json` puts the agent's closing statement in
the `result` field of its envelope on **stdout**, and on the clean-exit path
ghostrail discarded the whole envelope. The failure path already mines it via
`describeAgentFailure`; the noop path threw it away.

## Public surface

```ts
export function resultFromJson(stdout: string): string | undefined;
export function describeSilentRun(stdout: string, stderr: string): string;
```

and, on the agent outcome:

```ts
| { status: "noop"; reason?: string }
```

## `describeSilentRun`

Returns why a run that exited cleanly left no result document. Unlike
{@link describeAgentFailure}, this is not an error report: the run succeeded, it
just said nothing formally.

**Choosing the reason**, in order:

1. If `stdout` yields a non-empty string `result` field, that field is the
   reason. On a clean exit this is the agent's own closing statement, which is
   the single most useful thing an operator can be handed. Two shapes count,
   tried in this order: the whole of `stdout` parsed as one JSON object
   (`--output-format json`), then its **last non-empty line** parsed as one JSON
   object (`stream-json`).
2. Otherwise, a non-empty trimmed `stderr` is the reason.
3. Otherwise, a non-empty trimmed `stdout` is the reason, as raw text.
4. Otherwise the reason states both facts plainly: that the agent exited
   cleanly without writing a result, and that it produced no output. It must
   never be empty, because an empty reason returns the caller to exactly the
   ambiguity this exists to remove.

Note the deliberate difference from `describeAgentFailure`, which tries `stderr`
first. On a **failure**, stderr is where the error is. On a **clean exit**,
stderr is usually incidental warnings while the envelope holds the real account,
so the envelope wins.

**Bounding it.** A reason longer than 500 characters is truncated to 500 with a
trailing `…`, the same bound `describeAgentFailure` uses and for the same
reason: this string lands in a tracker comment and a run row. The fallback in
rule 4 is fixed text and is never truncated.

**Robustness.** Never throws, for any input. Non-JSON, truncated JSON, JSON that
is not an object, `null`, and a non-string `result` all fall through to the
later rules rather than erroring.

**Determinism and purity.** Same inputs always give the same output; no I/O.

## `resultFromJson`

Exported so both the failure path and the silent-run path share one definition
of "the agent's closing statement". Returns the trimmed non-empty `result`
string of the whole text parsed as JSON, else of the last non-empty line parsed
as JSON, else `undefined`. Never throws.

## `parseAgentResult`: the `noop` reason

A result document of `{"status":"noop"}` stays a valid noop with no reason: an
agent that says nothing more is not an error.

When the document carries a `reason`:

- a non-empty string `reason` is trimmed and carried on the outcome
- a `reason` that is absent, not a string, empty, or only whitespace is
  **omitted entirely** rather than carried as an empty string, so a consumer can
  test presence and get a truthful answer

No other status gains a `reason`, and adding one to a `done`/`blocked`/`failed`
document changes nothing about how that document parses.

## The agent adapter

When the agent writes a result document, that document decides the outcome,
including whether a noop carries a reason. Only when there is **no** result
document and the exit code is 0 does the adapter synthesize
`{status:"noop", reason: describeSilentRun(stdout, stderr)}`. A non-zero exit
still routes to `failed` via `describeAgentFailure`, unchanged.

So: a noop whose reason came from the agent's own document and a noop
synthesized from a silent run are both noops, but the second always carries a
reason, and that reason is the agent's own words when it spoke any.
