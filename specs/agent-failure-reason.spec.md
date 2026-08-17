# Spec: agent failure reason (`describeAgentFailure`)

Source of intent: TJ-1513. Written before the implementation.

## Problem

A failed run reported `claude exited 1: ` with nothing after the colon, leaving
nothing to debug. The error was built from the agent's stderr alone, but
ghostrail invokes `claude -p --output-format json`, which writes its result
envelope to **stdout**. On an auth failure that envelope reads:

```json
{"is_error":true,"result":"Not logged in · Please run /login","terminal_reason":"api_error", ...}
```

with an empty stderr. So the reason exists on every such failure and was thrown
away.

## Public surface

```ts
export const NO_OUTPUT_REASON = "the agent produced no output";
export function describeAgentFailure(exitCode: number, stdout: string, stderr: string): string;
```

## `describeAgentFailure`

Returns the one-line error recorded for a failed agent run. Always names the
exit code.

**Choosing the reason**, in order:

1. A non-empty trimmed `stderr` is the reason. It is the conventional place for
   errors, so when something did write there, that wins.
2. Otherwise, if `stdout` yields a non-empty string `result` field, that field is
   the reason. This is the output envelope's human-readable message. Two shapes
   count, tried in this order: the whole of `stdout` parsed as one JSON object
   (`--output-format json`), then its **last non-empty line** parsed as one JSON
   object (`stream-json`, which is JSONL and puts the final envelope last).
   Both formats are in the argument surface, and dumping raw JSONL as the reason
   would bury the message in noise.
3. Otherwise, a non-empty trimmed `stdout` is the reason, as raw text.
4. Otherwise the reason is {@link NO_OUTPUT_REASON}. There must never be a
   dangling colon with nothing after it, which is what made the original report
   undebuggable.

**Bounding it.** A reason longer than 500 characters is truncated to 500 with a
trailing `…`, because this string lands in a tracker comment and a run row. The
truncation applies to whichever reason was chosen.

**Robustness.** Never throws, for any input. `stdout` that is not JSON, is
truncated JSON, is JSON but not an object, is `null`, or has a non-string
`result`, all fall through to the later rules rather than erroring. JSON parsing
is best-effort: it is a convenience, never a requirement.

**The not-logged-in hint.** When the chosen reason mentions being not logged in
(case-insensitive), the result additionally carries a hint that env-var auth is
the fix and that a composed Claude profile redirects `HOME` away from the real
`~/.claude`. That combination is the specific trap: `writeProfile` deliberately
does not copy `.credentials.json`, so an interactive login is invisible to the
agent, while `CLAUDE_CODE_OAUTH_TOKEN` and `ANTHROPIC_API_KEY` are unaffected by
the redirect. The hint is appended, never replacing the reason.

**Determinism and purity.** Same inputs always give the same output; no I/O.
